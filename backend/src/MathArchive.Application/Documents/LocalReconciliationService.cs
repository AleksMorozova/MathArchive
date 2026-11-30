using MathArchive.Application.Files;
using Microsoft.Extensions.Logging;
using System.Security.Cryptography;
using System.Text.Json.Serialization;

namespace MathArchive.Application.Documents;

public sealed record LocalFileReference(Guid Id, string Hash, string FileName, long Size,
    [property: JsonRequired] int? Grade);
public sealed record ReconciliationMaterial(Guid Id, string Title, string FileName, long Size,
    int? Grade, int[] TrainerGrades, string? Hash, DateTimeOffset UpdatedAt)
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
    public static bool IsGrade(int? grade) => grade is null or >= 5 and <= 11;

    public static bool IsValid(LocalFileReference? file) => file is
        { Hash.Length: 64, FileName.Length: > 0 and <= 260, Size: > 0 and <= FileValidationRules.MaximumFileSize }
        && file.Id != Guid.Empty && IsGrade(file.Grade) && file.Hash.All(Uri.IsHexDigit)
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
            var status = identical.Any(x => x.IsInGrade(file.Grade)) ? "matched"
                : identical.Length > 0 ? "otherGrade"
                : incomplete ? "review"
                : sameName.Count(x => x.IsInGrade(file.Grade)) > 1 ? "review"
                : sameName.Any(x => x.IsInGrade(file.Grade)) ? "updated"
                : sameName.Length > 0 ? "review" : "missing";
            return new ReconciliationMatch(file.Id, status, identical, sameName, incomplete);
        }).ToArray();
    }

    public Task<IReadOnlyList<ReconciliationMaterial>> GetScopeAsync(int?[] grades, CancellationToken ct) =>
        repository.GetReconciliationScopeAsync(grades, ct);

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
