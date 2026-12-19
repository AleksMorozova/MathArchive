using MathArchive.Application.Documents;
using System.Buffers;
using System.Security.Cryptography;
using MathArchive.Application.Files;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace MathArchive.Infrastructure.Storage;

public sealed class LocalFileStorage(
    IOptions<LocalStorageOptions> options,
    ILogger<LocalFileStorage> logger,
    ICreateDiagnostics? diagnostics = null) : IFileStorage
{
    private readonly string rootPath = Path.GetFullPath(options.Value.RootPath);

    public async Task<StoredFileResult> SaveAsync(Stream stream, string originalFileName, string contentType, CancellationToken cancellationToken)
    {
        Directory.CreateDirectory(rootPath);

        var extension = Path.GetExtension(originalFileName).ToLowerInvariant();
        var storedFileName = $"{Guid.NewGuid():N}{extension}";
        var targetPath = GetSafePath(storedFileName);

        var ownsTarget = false;
        try
        {
            await using var target = new FileStream(targetPath, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, 81920, useAsync: true);
            ownsTarget = true;
            diagnostics?.Record("HashStarted", storedName: storedFileName);
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var buffer = ArrayPool<byte>.Shared.Rent(81920);
            try
            {
                int read;
                while ((read = await stream.ReadAsync(buffer.AsMemory(0, 81920), cancellationToken)) != 0)
                {
                    await target.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
                    hash.AppendData(buffer.AsSpan(0, read));
                }
                cancellationToken.ThrowIfCancellationRequested();
                var result = new StoredFileResult(Path.GetFileName(originalFileName), storedFileName, contentType,
                    target.Length, Convert.ToHexString(hash.GetHashAndReset()));
                diagnostics?.Record("HashCompleted");
                return result;
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(buffer);
            }
        }
        catch (Exception saveException)
        {
            try
            {
                if (ownsTarget)
                {
                    diagnostics?.Record("PartialCleanupStarted");
                    File.Delete(targetPath);
                    diagnostics?.Record("PartialCleanupCompleted");
                }
            }
            catch (Exception cleanupException)
            {
                logger.LogWarning(
                    cleanupException,
                    "Failed to remove partially written file {StoredFileName} after file save failed with {SaveExceptionType}.",
                    storedFileName,
                    saveException.GetType().Name);
            }

            throw;
        }
    }

    public Task<Stream?> TryOpenReadAsync(string storedFileName, CancellationToken cancellationToken)
    {
        var path = GetSafePath(storedFileName);
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            return Task.FromResult<Stream?>(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete));
        }
        catch (FileNotFoundException)
        {
            return Task.FromResult<Stream?>(null);
        }
        catch (DirectoryNotFoundException)
        {
            return Task.FromResult<Stream?>(null);
        }
    }

    public Task DeleteAsync(string storedFileName, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var path = GetSafePath(storedFileName);
        if (File.Exists(path))
        {
            File.Delete(path);
        }

        return Task.CompletedTask;
    }

    public Task<IReadOnlyList<StoredFileInfo>> ListAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        Directory.CreateDirectory(rootPath);

        IReadOnlyList<StoredFileInfo> files = new DirectoryInfo(rootPath)
            .EnumerateFiles("*", SearchOption.TopDirectoryOnly)
            .Select(file => new StoredFileInfo(file.Name, file.Length, file.LastWriteTimeUtc))
            .OrderBy(file => file.StoredFileName, StringComparer.OrdinalIgnoreCase)
            .ToList();

        return Task.FromResult(files);
    }

    private string GetSafePath(string storedFileName)
    {
        if (string.IsNullOrWhiteSpace(storedFileName) || storedFileName.IndexOfAny(['/', '\\', ':']) >= 0 || storedFileName is "." or "..")
            throw new InvalidOperationException("Stored file name must be a single safe file name.");
        var fileName = Path.GetFileName(storedFileName);
        var fullPath = Path.GetFullPath(Path.Combine(rootPath, fileName));

        if (!fullPath.StartsWith(Path.TrimEndingDirectorySeparator(rootPath) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Stored file name resolves outside the storage root.");
        }

        return fullPath;
    }
}
