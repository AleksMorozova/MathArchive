using MathArchive.Application.Common;
using MathArchive.Domain.Documents;

namespace MathArchive.Application.Documents;

public interface IDocumentRepository
{
    Task<PagedResult<Document>> SearchAsync(DocumentQueryParameters parameters, CancellationToken cancellationToken);

    Task<Document?> GetByIdAsync(Guid id, bool track, CancellationToken cancellationToken);

    async Task<Document?> GetPublicByIdAsync(Guid id, CancellationToken ct)
    {
        var document = await GetByIdAsync(id, track: false, ct);
        return document is not null && Document.PublicVisibility.Compile()(document) ? document : null;
    }

    Task<bool> SetActivationAsync(Guid id, bool isActive, DateTimeOffset now, CancellationToken ct) =>
        throw new NotSupportedException();

    Task<IReadOnlyList<PublicDocumentSitemapEntry>> GetPublicSitemapAsync(CancellationToken ct) =>
        throw new NotSupportedException();

    Task<DocumentActivationCounts> GetActivationCountsAsync(CancellationToken ct) =>
        throw new NotSupportedException();

    Task<IReadOnlyList<Document>> GetByGradeAsync(int grade, bool track, CancellationToken cancellationToken);

    Task<IReadOnlyList<string>> GetTopicsAsync(CancellationToken cancellationToken, bool admin = false);

    Task<IReadOnlyList<DocumentStorageReference>> GetStorageReferencesAsync(CancellationToken cancellationToken) =>
        throw new NotSupportedException("This repository implementation does not support storage audits.");

    Task<IReadOnlyList<ReconciliationMaterial>> FindReconciliationMaterialsAsync(string[] hashes, string[] names,
        long[] sizes, CancellationToken ct) => throw new NotSupportedException();
    Task<Dictionary<Guid, Document>> GetArchiveDocumentsAsync(Guid[] ids, CancellationToken ct)
        => throw new NotSupportedException();
    Task<IReadOnlyList<ReconciliationMaterial>> GetReconciliationScopeAsync(int?[] grades, CancellationToken ct, long? includeUnhashedSize = null)
        => throw new NotSupportedException();
    Task<IReadOnlyList<HashBackfillItem>> GetUnhashedFilesAsync(Guid? after, int limit, CancellationToken ct)
        => throw new NotSupportedException();
    Task<bool> TrySetContentHashAsync(HashBackfillItem item, string hash, CancellationToken ct)
        => throw new NotSupportedException();

    Task WithStoredFileLockAsync(string storedFileName, Func<Task> operation, CancellationToken ct);
    Task LockReviewedUploadAsync(string hash, string fileName, CancellationToken ct);
    Task<bool> IsStoredFileReferencedAsync(string storedFileName, CancellationToken ct);
    Task RecordDownloadAsync(Document document, CancellationToken ct);

    void Add(Document document);

    void Remove(Document document);

    Task SaveChangesAsync(CancellationToken cancellationToken);
}
