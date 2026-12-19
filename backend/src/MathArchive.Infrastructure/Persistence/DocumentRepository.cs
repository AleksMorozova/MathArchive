using System.Data;
using Npgsql;
using MathArchive.Application.Common;
using MathArchive.Application.Assistant;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure.Assistant;
using MathArchive.Application.Documents;
using MathArchive.Domain.Documents;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace MathArchive.Infrastructure.Persistence;

public sealed class DocumentRepository(MathArchiveDbContext dbContext, ICreateDiagnostics? diagnostics = null, ILogger<DocumentRepository>? logger = null, IAssistantStore? assistantStore = null) : IDocumentRepository
{
    public async Task<PagedResult<Document>> SearchAsync(DocumentQueryParameters parameters, CancellationToken cancellationToken)
    {
        var query = dbContext.Documents.AsQueryable();
        if (!parameters.IncludeNonPublic) query = query.Where(Document.PublicVisibility);
        else if (parameters.IsActive is { } isActive) query = query.Where(x => x.IsActive == isActive);

        if (!string.IsNullOrWhiteSpace(parameters.Search))
        {
            var search = EscapeLikePattern(parameters.Search.Trim());
            var pattern = $"%{search}%";
            query = query.Where(x =>
                EF.Functions.ILike(x.Title, pattern) ||
                (x.Description != null && EF.Functions.ILike(x.Description, pattern)) ||
                EF.Functions.ILike(x.Topic, pattern));
        }

        if (parameters.GeneralOnly)
        {
            query = query.Where(x => x.Grade == null);
        }
        else if (parameters.Grade.HasValue)
        {
            query = query.Where(x => (x.Grade == parameters.Grade.Value || x.TrainerGrades.Contains(parameters.Grade.Value)));
        }

        if (!string.IsNullOrWhiteSpace(parameters.Topic))
        {
            query = query.Where(x => x.Topic == parameters.Topic);
        }

        if (parameters.DocumentType.HasValue)
        {
            query = query.Where(x => x.DocumentType == parameters.DocumentType.Value);
        }

        if (parameters.CreatedFrom.HasValue)
        {
            var createdFrom = new DateTimeOffset(parameters.CreatedFrom.Value.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
            query = query.Where(x => x.CreatedAt >= createdFrom);
        }

        if (parameters.CreatedTo.HasValue)
        {
            var createdToExclusive = new DateTimeOffset(parameters.CreatedTo.Value.AddDays(1).ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
            query = query.Where(x => x.CreatedAt < createdToExclusive);
        }

        await using var snapshot = await dbContext.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        var totalCount = await query.CountAsync(cancellationToken);
        var totalPages = totalCount == 0 ? 0 : (int)Math.Ceiling(totalCount / (double)parameters.PageSize);

        IOrderedQueryable<Document> orderedQuery;
        if (parameters.Sort == DocumentSortOrder.CreatedAtDescending)
        {
            orderedQuery = query.OrderByDescending(x => x.CreatedAt).ThenByDescending(x => x.Id);
        }
        else if (parameters.Grade.HasValue && !parameters.GeneralOnly)
        {
            orderedQuery = query
                .OrderBy(x => x.DisplayOrder == 0)
                .ThenBy(x => x.DisplayOrder)
                .ThenByDescending(x => x.CreatedAt)
                .ThenByDescending(x => x.Id);
        }
        else
        {
            orderedQuery = query
                .OrderBy(x => x.Grade == null)
                .ThenBy(x => x.Grade)
                .ThenByDescending(x => x.CreatedAt)
                .ThenByDescending(x => x.Id);
        }

        var items = await orderedQuery
            .AsNoTracking()
            .Skip((parameters.Page - 1) * parameters.PageSize)
            .Take(parameters.PageSize)
            .ToListAsync(cancellationToken);

        await snapshot.CommitAsync(cancellationToken);
        return new PagedResult<Document>(items, parameters.Page, parameters.PageSize, totalCount, totalPages);
    }

    public Task<Document?> GetByIdAsync(Guid id, bool track, CancellationToken cancellationToken)
    {
        var query = track ? dbContext.Documents : dbContext.Documents.AsNoTracking();
        return query.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
    }

    public Task<Document?> GetPublicByIdAsync(Guid id, CancellationToken ct) =>
        dbContext.Documents.AsNoTracking().Where(Document.PublicVisibility).SingleOrDefaultAsync(x => x.Id == id, ct);

    public async Task<bool> SetActivationAsync(Guid id, bool isActive, DateTimeOffset now, CancellationToken ct)
    {
        var settings = isActive && assistantStore is not null ? await assistantStore.GetSettingsAsync(ct) : null;
        await using var transaction = await dbContext.Database.BeginTransactionAsync(ct);
        DateTimeOffset? deactivatedAt = isActive ? null : now;
        var updated = await dbContext.Documents.Where(x => x.Id == id && x.IsActive != isActive)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(x => x.IsActive, isActive)
                .SetProperty(x => x.DeactivatedAtUtc, deactivatedAt), ct);
        if (updated == 0)
            return await dbContext.Documents.AnyAsync(x => x.Id == id, ct);

        if (isActive)
        {
            // Legacy documents may have no persisted index state. Keep existing work and embeddings.
            await dbContext.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO rag_index_states
                    ("MaterialId", "Fingerprint", "Status", "FullReindex", "SourceFingerprint", "ExtractionMethod", "ExtractionStatus")
                VALUES ({id}, '', 'Pending', FALSE, '', '', 'Pending')
                ON CONFLICT ("MaterialId") DO NOTHING
                """, ct);

            var state = await dbContext.Set<RagIndexState>().AsNoTracking().SingleAsync(x => x.MaterialId == id, ct);
            if (state.Status == "Indexed")
            {
                var document = await dbContext.Documents.AsNoTracking().SingleAsync(x => x.Id == id, ct);
                var hasChunks = await dbContext.Set<RagChunk>().AnyAsync(x => x.MaterialId == id, ct);
                if (!hasChunks || (settings is not null && state.Fingerprint != RagIndexer.Fingerprint(document, state, settings)))
                    await dbContext.Set<RagIndexState>().Where(x => x.MaterialId == id && x.Status == "Indexed")
                        .ExecuteUpdateAsync(setters => setters.SetProperty(x => x.Status, "Pending"), ct);
            }
        }

        await transaction.CommitAsync(ct);
        logger?.LogInformation("Document {DocumentId} activation changed to {IsActive}.", id, isActive);
        return true;
    }

    public async Task<IReadOnlyList<PublicDocumentSitemapEntry>> GetPublicSitemapAsync(CancellationToken ct) =>
        await dbContext.Documents.AsNoTracking().Where(Document.PublicVisibility)
            .OrderBy(x => x.Id).Select(x => new PublicDocumentSitemapEntry(x.Id, x.UpdatedAt)).ToArrayAsync(ct);

    public async Task<DocumentActivationCounts> GetActivationCountsAsync(CancellationToken ct)
    {
        var counts = await dbContext.Documents.GroupBy(x => x.IsActive)
            .Select(group => new { IsActive = group.Key, Count = group.Count() }).ToArrayAsync(ct);
        return new(counts.Sum(x => x.Count), counts.SingleOrDefault(x => x.IsActive)?.Count ?? 0,
            counts.SingleOrDefault(x => !x.IsActive)?.Count ?? 0);
    }

    public async Task<IReadOnlyList<Document>> GetByGradeAsync(int grade, bool track, CancellationToken cancellationToken)
    {
        var query = track ? dbContext.Documents : dbContext.Documents.AsNoTracking();
        return await query
            .Where(x => x.Grade == grade)
            .OrderBy(x => x.DisplayOrder == 0)
            .ThenBy(x => x.DisplayOrder)
            .ThenByDescending(x => x.CreatedAt)
            .ThenByDescending(x => x.Id)
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<string>> GetTopicsAsync(CancellationToken cancellationToken, bool admin = false)
    {
        var query = dbContext.Documents.AsNoTracking();
        if (!admin) query = query.Where(Document.PublicVisibility);
        return await query
            .Select(x => x.Topic)
            .Distinct()
            .OrderBy(x => x)
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<DocumentStorageReference>> GetStorageReferencesAsync(CancellationToken cancellationToken)
    {
        return await dbContext.Documents
            .AsNoTracking()
            .OrderBy(x => x.Title)
            .Select(x => new DocumentStorageReference(x.Id, x.Title, x.StoredFileName, x.FileSize))
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<ReconciliationMaterial>> FindReconciliationMaterialsAsync(
        string[] hashes, string[] names, long[] sizes, CancellationToken ct) =>
        await ProjectReconciliation(dbContext.Documents.Where(x =>
            (x.ContentHash != null && hashes.Contains(x.ContentHash)) ||
            names.Contains(x.OriginalFileName.ToLower()) ||
            (x.ContentHash == null && sizes.Contains(x.FileSize)))).ToListAsync(ct);

    public Task<Dictionary<Guid, Document>> GetArchiveDocumentsAsync(Guid[] ids, CancellationToken ct) =>
        dbContext.Documents.AsNoTracking().Where(x => ids.Contains(x.Id)).ToDictionaryAsync(x => x.Id, ct);

    public async Task<IReadOnlyList<ReconciliationMaterial>> GetReconciliationScopeAsync(int?[] grades, CancellationToken ct, long? includeUnhashedSize = null)
    {
        var numbered = grades.OfType<int>().ToArray();
        var general = grades.Contains(null);
        return await ProjectReconciliation(dbContext.Documents.Where(x =>
            (general && x.Grade == null) || (x.Grade.HasValue && numbered.Contains(x.Grade.Value)) ||
            x.TrainerGrades.Any(grade => numbered.Contains(grade)) ||
            (includeUnhashedSize.HasValue && x.ContentHash == null && x.FileSize == includeUnhashedSize))).ToListAsync(ct);
    }

    private static IQueryable<ReconciliationMaterial> ProjectReconciliation(IQueryable<Document> query) =>
        query.AsNoTracking().OrderBy(x => x.Title).ThenBy(x => x.Id).Select(x => new ReconciliationMaterial(
            x.Id, x.Title, x.OriginalFileName, x.FileSize, x.Grade, x.TrainerGrades, x.ContentHash, x.UpdatedAt, x.CreatedAt, x.Topic, x.IsActive));

    public async Task<IReadOnlyList<HashBackfillItem>> GetUnhashedFilesAsync(Guid? after, int limit, CancellationToken ct)
    {
        var query = dbContext.Documents.AsNoTracking().Where(x => x.ContentHash == null);
        if (after is { } cursor)
            query = query.Where(x => x.Id.CompareTo(cursor) > 0);
        return await query.OrderBy(x => x.Id).Take(limit)
            .Select(x => new HashBackfillItem(x.Id, x.StoredFileName, x.FileSize)).ToListAsync(ct);
    }

    public async Task<bool> TrySetContentHashAsync(HashBackfillItem item, string hash, CancellationToken ct) =>
        await dbContext.Documents.Where(x => x.Id == item.Id && x.StoredFileName == item.StoredFileName && x.ContentHash == null)
            .ExecuteUpdateAsync(setters => setters.SetProperty(x => x.ContentHash, hash), ct) == 1;

    public async Task WithStoredFileLockAsync(string storedFileName, Func<Task> operation, CancellationToken ct)
    {
        var commitStarted = false;
        try
        {
            await using var transaction = await dbContext.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
            await dbContext.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT pg_advisory_xact_lock(12001, hashtext({storedFileName.ToUpperInvariant()}))", ct);
            await operation();
            if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.BeforeTransactionCommit);
            ct.ThrowIfCancellationRequested();

            // A transport failure after this point can leave a committed reference.
            diagnostics?.Record("CommitStarted");
            commitStarted = true;
            await transaction.CommitAsync(CancellationToken.None);
            diagnostics?.Record("CommitCompleted");
            if (diagnostics is not null) await diagnostics.PauseAsync(CreateCheckpoint.AfterTransactionCommit);
        }
        catch (Exception exception) when (commitStarted)
        {
            throw new DocumentCommitUnknownException(exception);
        }
    }

    public Task LockReviewedUploadAsync(string hash, string fileName, CancellationToken ct) =>
        dbContext.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT pg_advisory_xact_lock(12002, keys.lock_id)
            FROM (
                SELECT DISTINCT lock_id
                FROM (VALUES (hashtext('hash:' || {hash})), (hashtext('name:' || {fileName}))) AS identities(lock_id)
                ORDER BY lock_id
            ) AS keys
            """, ct);

    public async Task<bool> IsStoredFileReferencedAsync(string storedFileName, CancellationToken ct)
    {
        var names = await dbContext.Documents.Select(x => x.StoredFileName).ToListAsync(ct);
        return names.Contains(storedFileName, StringComparer.OrdinalIgnoreCase);
    }

    public async Task RecordDownloadAsync(Document document, CancellationToken ct)
    {
        await dbContext.Documents.Where(x => x.Id == document.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(x => x.DownloadCount, x => x.DownloadCount + 1), ct);
    }

    public void Add(Document document)
    {
        dbContext.Documents.Add(document);
    }

    public void Remove(Document document)
    {
        dbContext.Documents.Remove(document);
    }

    public async Task SaveChangesAsync(CancellationToken cancellationToken)
    {
        dbContext.ChangeTracker.DetectChanges();
        var changed = dbContext.ChangeTracker.Entries<Document>().Where(x =>
            x.State == EntityState.Added || (x.State == EntityState.Modified &&
            new[] { nameof(Document.Title), nameof(Document.Description), nameof(Document.Grade), nameof(Document.Topic), nameof(Document.StoredFileName) }
                .Any(name => x.Property(name).IsModified))).ToArray();
        foreach (var entry in changed)
        {
            var state = await dbContext.Set<MathArchive.Domain.Assistant.RagIndexState>().FindAsync([entry.Entity.Id], cancellationToken);
            if (state is null) dbContext.Add(state = new MathArchive.Domain.Assistant.RagIndexState { MaterialId = entry.Entity.Id });
            state.Status = "Pending";
            if (entry.Property(nameof(Document.StoredFileName)).IsModified)
            {
                state.ApprovedText = null;
                state.ExtractedText = null;
                state.SourceFingerprint = "";
                state.ExtractionMethod = "";
                state.ExtractionStatus = "Pending";
                state.ExtractedAt = null;
                state.ExtractionError = null;
            }
        }
        try
        {
            await dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (
            exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } postgres)
        {
            if (postgres.ConstraintName == "pk_documents" && changed.Any(entry => entry.State == EntityState.Added))
                throw new MaterialChangedException();

            throw new InvalidOperationException("An unexpected constraint rejected a document write.", exception);
        }
    }

    private static string EscapeLikePattern(string value)
    {
        return value.Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);
    }
}
