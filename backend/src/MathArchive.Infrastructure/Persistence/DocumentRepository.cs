using MathArchive.Application.Common;
using MathArchive.Application.Documents;
using MathArchive.Domain.Documents;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Infrastructure.Persistence;

public sealed class DocumentRepository(MathArchiveDbContext dbContext) : IDocumentRepository
{
    public async Task<PagedResult<Document>> SearchAsync(DocumentQueryParameters parameters, CancellationToken cancellationToken)
    {
        var query = dbContext.Documents.AsQueryable();
        if (!parameters.IncludeUnpublished) query = query.Where(x => x.DocumentType != DocumentType.InteractiveTrainer || x.TrainerPublished);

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

        return new PagedResult<Document>(items, parameters.Page, parameters.PageSize, totalCount, totalPages);
    }

    public Task<Document?> GetByIdAsync(Guid id, bool track, CancellationToken cancellationToken)
    {
        var query = track ? dbContext.Documents : dbContext.Documents.AsNoTracking();
        return query.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);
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

    public async Task<IReadOnlyList<string>> GetTopicsAsync(CancellationToken cancellationToken)
    {
        return await dbContext.Documents
            .AsNoTracking()
            .Where(x => x.DocumentType != DocumentType.InteractiveTrainer || x.TrainerPublished)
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

    public async Task<IReadOnlyList<ReconciliationMaterial>> GetReconciliationScopeAsync(int?[] grades, CancellationToken ct)
    {
        var numbered = grades.OfType<int>().ToArray();
        var general = grades.Contains(null);
        return await ProjectReconciliation(dbContext.Documents.Where(x =>
            (general && x.Grade == null) || (x.Grade.HasValue && numbered.Contains(x.Grade.Value)) ||
            x.TrainerGrades.Any(grade => numbered.Contains(grade)))).ToListAsync(ct);
    }

    private static IQueryable<ReconciliationMaterial> ProjectReconciliation(IQueryable<Document> query) =>
        query.AsNoTracking().OrderBy(x => x.Title).ThenBy(x => x.Id).Select(x => new ReconciliationMaterial(
            x.Id, x.Title, x.OriginalFileName, x.FileSize, x.Grade, x.TrainerGrades, x.ContentHash, x.UpdatedAt, x.CreatedAt, x.Topic));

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
        await dbContext.SaveChangesAsync(cancellationToken);
    }

    private static string EscapeLikePattern(string value)
    {
        return value.Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);
    }
}
