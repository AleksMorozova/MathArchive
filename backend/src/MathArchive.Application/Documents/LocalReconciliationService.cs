using System.Globalization;
using System.IO.Compression;
using FluentValidation;
using FluentValidation.Results;
using MathArchive.Application.Files;
using MathArchive.Domain.Documents;
using Microsoft.Extensions.Logging;
using System.Security.Cryptography;
using System.Text.Json.Serialization;

namespace MathArchive.Application.Documents;

public sealed record LocalFileReference(Guid Id, string Hash, string FileName, long Size,
    [property: JsonRequired] int? Grade, bool GradeUnknown = false);
public sealed record ReconciliationMaterial(Guid Id, string Title, string FileName, long Size,
    int? Grade, int[] TrainerGrades, string? Hash, DateTimeOffset UpdatedAt, DateTimeOffset CreatedAt, string Topic, bool IsActive = true)
{
    public bool IsInGrade(int? grade) => Grade == grade || (grade.HasValue && TrainerGrades.Contains(grade.Value));
}

public sealed record ReconciliationMatch(Guid Id, string Status, ReconciliationMaterial[] Identical,
    ReconciliationMaterial[] SameName, bool Incomplete);
public sealed record HashBackfillItem(Guid Id, string StoredFileName, long Size);
public sealed record HashBackfillResult(Guid? Cursor, int Checked, int Indexed, int Failed);

public sealed class LocalReconciliationService(IDocumentRepository repository, IFileStorage storage,
    ILogger<LocalReconciliationService> logger)
{
    public const int BatchSize = 100;
    public const int BackfillBatchSize = 16;
    public const int ArchiveFileLimit = 5000;
    private const long ArchiveSizeLimit = 512L * 1024 * 1024;
    public static bool IsGrade(int? grade) => grade is null or >= 5 and <= 11;

    public static bool IsValid(LocalFileReference? file) => file is
        { Hash.Length: 64, FileName.Length: > 0 and <= 260, Size: > 0 and <= FileValidationRules.MaximumFileSize }
        && file.Id != Guid.Empty && IsGrade(file.Grade) && (!file.GradeUnknown || file.Grade is null) && file.Hash.All(Uri.IsHexDigit)
        && !string.IsNullOrWhiteSpace(file.FileName) && !file.FileName.Any(char.IsControl)
        && file.FileName.IndexOfAny(['/', '\\', ':']) < 0 && FileValidationRules.IsAllowedExtension(file.FileName);

    public async Task<ReconciliationMatch[]> CompareAsync(LocalFileReference[] files, CancellationToken ct)
    {
        var hashes = files.Select(x => x.Hash.ToUpperInvariant()).Distinct().ToArray();
        var names = files.Select(x => x.FileName.ToLowerInvariant()).Distinct().ToArray();
        var sizes = files.Select(x => x.Size).Distinct().ToArray();
        var materials = await repository.FindReconciliationMaterialsAsync(hashes, names, sizes, ct);
        var byHash = materials.Where(x => x.Hash != null).ToLookup(x => x.Hash!, StringComparer.OrdinalIgnoreCase);
        var byName = materials.ToLookup(x => x.FileName, StringComparer.OrdinalIgnoreCase);
        var unknownSizes = materials.Where(x => x.Hash == null).Select(x => x.Size).ToHashSet();
        return files.Select(file =>
        {
            var identical = byHash[file.Hash].ToArray();
            var sameName = byName[file.FileName].Where(x => !string.Equals(x.Hash, file.Hash, StringComparison.OrdinalIgnoreCase)).ToArray();
            var incomplete = unknownSizes.Contains(file.Size) || sameName.Any(x => x.Hash == null);
            var expectedNames = sameName.Count(x => file.GradeUnknown || x.IsInGrade(file.Grade));
            var status = identical.Any(x => file.GradeUnknown || x.IsInGrade(file.Grade)) ? "matched"
                : identical.Length > 0 ? "otherGrade"
                : incomplete ? "review"
                : expectedNames > 1 ? "review"
                : expectedNames == 1 ? "updated"
                : sameName.Length > 0 ? "review" : "missing";
            return new ReconciliationMatch(file.Id, status, identical, sameName, incomplete);
        }).ToArray();
    }

    public Task<IReadOnlyList<ReconciliationMaterial>> GetScopeAsync(int?[] grades, CancellationToken ct) =>
        repository.GetReconciliationScopeAsync(grades, ct);

    public async Task<Stream> CreateArchiveAsync(Guid[] documentIds, CancellationToken ct)
    {
        var documents = await repository.GetArchiveDocumentsAsync(documentIds, ct);
        foreach (var id in documentIds)
            if (!documents.ContainsKey(id)) throw new MaterialFileNotFoundException(id);

        if (documents.Values.Sum(material => material.FileSize) > ArchiveSizeLimit)
            throw new ValidationException([new ValidationFailure("documentIds",
                "Архів перевищує 512 МіБ. Виберіть меншу групу матеріалів.")]);

        var path = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        var output = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None,
            81920, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
        try
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
            {
                foreach (var id in documentIds)
                {
                    ct.ThrowIfCancellationRequested();
                    var material = documents[id];
                    await using var file = await storage.TryOpenReadAsync(material.StoredFileName, ct);
                    if (file is null || (file.CanSeek && file.Length != material.FileSize))
                        throw new MaterialFileNotFoundException(id);

                    var entry = archive.CreateEntry(ArchiveName(material, names), CompressionLevel.NoCompression);
                    await using var target = entry.Open();
                    await file.CopyToAsync(target, ct);
                }
            }
            output.Position = 0;
            return output;
        }
        catch
        {
            await output.DisposeAsync();
            throw;
        }
    }

    private static string ArchiveName(Document material, HashSet<string> names)
    {
        // Apply portable filename rules regardless of the server's operating system.
        var name = material.OriginalFileName.Replace('\\', '/').Split('/')[^1];
        name = new string(name.Select(c => char.IsControl(c) || "<>:\"|?*".Contains(c) ? '_' : c).ToArray()).Trim(' ', '.');
        if (name.Length == 0) name = "material";
        var stem = Path.GetFileNameWithoutExtension(name);
        var extension = Path.GetExtension(name);
        var device = name.Split('.')[0].TrimEnd(' ').ToUpperInvariant();
        if (device is "CON" or "PRN" or "AUX" or "NUL" ||
            (device.Length == 4 && (device.StartsWith("COM") || device.StartsWith("LPT")) && char.IsNumber(device[3])))
            stem = "_" + stem;
        // Keep space for numeric suffixes and stay below common filesystem name limits.
        while (System.Text.Encoding.UTF8.GetByteCount(stem + extension) > 230)
        {
            if (stem.Length > 1) stem = TrimLastCharacter(stem);
            else extension = TrimLastCharacter(extension);
        }

        var directory = "MathArchive-missing/" + (material.Grade?.ToString(CultureInfo.InvariantCulture) ?? "общее") + "/";
        var candidate = directory + stem + extension;
        for (var suffix = 2; !names.Add(candidate.Normalize()); suffix++)
            candidate = directory + stem + " (" + suffix + ")" + extension;
        return candidate;
    }

    private static string TrimLastCharacter(string value) =>
        value[..^(value.Length > 1 && char.IsSurrogatePair(value[^2], value[^1]) ? 2 : 1)];

    public async Task<HashBackfillResult> BackfillAsync(Guid? after, CancellationToken ct)
    {
        var items = await repository.GetUnhashedFilesAsync(after, BackfillBatchSize, ct);
        var indexed = 0;
        var failed = 0;
        foreach (var item in items)
        {
            ct.ThrowIfCancellationRequested();
            string hash;
            try
            {
                await using var stream = await storage.TryOpenReadAsync(item.StoredFileName, ct);
                if (stream is null || (stream.CanSeek && stream.Length != item.Size))
                {
                    failed++;
                    continue;
                }
                hash = Convert.ToHexString(await SHA256.HashDataAsync(stream, ct));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
            {
                logger.LogWarning(error, "Could not index content hash for material {DocumentId}.", item.Id);
                failed++;
                continue;
            }
            // The physical filename changes with every replacement.
            if (await repository.TrySetContentHashAsync(item, hash, ct))
                indexed++;
        }
        return new(items.Count == BackfillBatchSize ? items[^1].Id : null, items.Count, indexed, failed);
    }
}
