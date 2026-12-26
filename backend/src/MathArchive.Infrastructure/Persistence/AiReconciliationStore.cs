using System.Data;
using System.Text.Json;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using MathArchive.Application.Common;
using MathArchive.Domain.AiUsage;
using MathArchive.Infrastructure.Assistant;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace MathArchive.Infrastructure.Persistence;

internal sealed class AiReconciliationStore(MathArchiveDbContext db, IClock clock, IOptions<AssistantOptions> assistant,
    ILogger<AiReconciliationStore> logger)
    : IAiReconciliationStore
{
    private DbSet<AiBillingImportRow> Imports => db.Set<AiBillingImportRow>();
    private DbSet<AiReconciliationRunRow> Runs => db.Set<AiReconciliationRunRow>();
    private DbSet<AiReconciliationReviewRow> Reviews => db.Set<AiReconciliationReviewRow>();

    public async Task<AiImportPreview> PreviewAsync(AiParsedBilling parsed, CancellationToken ct)
    {
        if (parsed.Report is not { } report) return parsed.Preview;
        var previous = await Imports.AsNoTracking().Where(x => x.Checksum == parsed.Preview.Checksum)
            .Select(x => (Guid?)x.Id).SingleOrDefaultAsync(ct);
        if (previous.HasValue) return parsed.Preview with { State = AiImportState.Duplicate, ReportId = previous };
        var active = await Intersections(report.Provider, report.Organization, report.Project, report.From, report.ToExclusive)
            .Select(x => new { x.Id, x.From, x.ToExclusive }).ToListAsync(ct);
        if (active.Any(x => x.From != report.From || x.ToExclusive != report.ToExclusive))
            return parsed.Preview with { State = AiImportState.Overlap };
        return active.Count == 0 ? parsed.Preview :
            parsed.Preview with { State = AiImportState.Revision, CurrentRevisionId = active.Single().Id };
    }

    public async Task<AiImportPreview> ImportAsync(AiParsedBilling parsed, AiImportConfirmation confirmation, string actor, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("billing_import");
        try
        {
            if (parsed.Report is not { } report)
                throw Fault("Звіт має помилки. Перевірте попередній перегляд.");
            if (parsed.Preview.Checksum != confirmation.Checksum || parsed.Preview.SourceChecksum != confirmation.SourceChecksum)
                throw Fault("Файл змінився після попереднього перегляду.", 409);

            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            // Distinct from Phase 3 budget locks. Serializes the overlap check with publication.
            await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(12005, 1)", ct);
            var preview = await PreviewAsync(parsed, ct);
            if (preview.State == AiImportState.Duplicate)
            {
                AiTelemetry.Event("BillingImportDuplicate");
                return preview;
            }
            if (preview.State == AiImportState.Overlap)
                throw Fault("Період частково перетинається з чинним звітом. Підготуйте звіт за окремий період або за той самий період.", 409);
            if (preview.CurrentRevisionId != confirmation.CurrentRevisionId)
                throw Fault("Чинна версія змінилася. Оновіть попередній перегляд.", 409);
            if (preview.CurrentRevisionId is { } id)
            {
                await Imports.Where(x => x.Id == id && x.Active)
                    .ExecuteUpdateAsync(x => x.SetProperty(r => r.Active, false), ct);
            }
            var row = new AiBillingImportRow
            {
                Id = Guid.NewGuid(), Provider = report.Provider, Organization = report.Organization,
                ProjectKey = report.Project ?? "", From = report.From, ToExclusive = report.ToExclusive,
                Checksum = preview.Checksum!, SourceChecksum = preview.SourceChecksum!, Supersedes = preview.CurrentRevisionId,
                Active = true, Actor = actor, ImportedAt = clock.UtcNow, SummaryJson = Serialize(preview.Report!),
                RowsJson = Serialize(report.Rows), RowCount = report.Rows.Length
            };
            Imports.Add(row);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            AiTelemetry.Event("BillingImportSucceeded");
            logger.LogInformation("Imported AI billing report {ImportId}, replacing {PreviousImportId}", row.Id, row.Supersedes);
            return preview with { ReportId = row.Id };
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            AiTelemetry.Event("BillingImportFailed");
            throw;
        }
    }

    public async Task<AiImportedReport[]> ReportsAsync(AiReconciliationListQuery filter, CancellationToken ct)
    {
        var rows = Imports.AsNoTracking().AsQueryable();
        if (filter.Provider is not null) rows = rows.Where(x => x.Provider == filter.Provider);
        if (filter.Organization is not null) rows = rows.Where(x => x.Organization == filter.Organization);
        if (filter.Project is not null) rows = rows.Where(x => x.ProjectKey == filter.Project);
        if (filter.From.HasValue) rows = rows.Where(x => x.ToExclusive > filter.From);
        if (filter.ToExclusive.HasValue) rows = rows.Where(x => x.From < filter.ToExclusive);
        return (await rows.OrderByDescending(x => x.ImportedAt).ThenByDescending(x => x.Id)
            .Skip((filter.Page - 1) * 20).Take(20).Select(x => new
            {
                x.Id, x.Supersedes, x.Active, x.ImportedAt, x.Actor, x.Checksum, x.SourceChecksum, x.SummaryJson, x.RowCount
            }).ToListAsync(ct))
            .Select(x => new AiImportedReport(x.Id, x.Supersedes, x.Active, x.ImportedAt, x.Actor, x.Checksum,
                x.SourceChecksum, Deserialize<AiBillingSummary>(x.SummaryJson), x.RowCount)).ToArray();
    }

    public async Task<AiBillingEvidence?> EvidenceAsync(Guid id, CancellationToken ct)
    {
        var row = await Imports.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        return row is null ? null : new(new(row.Id, row.Supersedes, row.Active, row.ImportedAt, row.Actor, row.Checksum,
            row.SourceChecksum, Deserialize<AiBillingSummary>(row.SummaryJson), row.RowCount), Deserialize<AiBillingRow[]>(row.RowsJson));
    }

    public async Task<AiReconciliationRun> RunAsync(AiReconciliationQuery query, AiReconciliationOptions options, string actor, CancellationToken ct)
    {
        var id = Guid.NewGuid();
        using var timing = AiTelemetry.Measure("billing_reconciliation", correlation: id);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var now = clock.UtcNow;
        var reports = await Intersections(query.Provider, query.Organization, query.Project, query.From, query.ToExclusive).ToListAsync(ct);
        var evidence = reports.Select(r =>
        {
            var summary = Deserialize<AiBillingSummary>(r.SummaryJson);
            return (r.Id, new AiBillingReport(1, r.Provider, r.Organization, summary.Project, r.From, r.ToExclusive,
                summary.Currency, summary.SourceReference, summary.Complete, Deserialize<AiBillingRow[]>(r.RowsJson)));
        }).ToArray();
        var local = options.Confirms(query) ? await AggregateAsync(query, now, ct) : null;
        var result = AiReconciliationComparison.Compare(query, options, local, evidence, DateOnly.FromDateTime(now.UtcDateTime));
        var row = new AiReconciliationRunRow
        {
            Id = id, Provider = query.Provider, Organization = query.Organization, Project = query.Project,
            From = query.From, ToExclusive = query.ToExclusive, Model = query.Model, Operation = query.Operation, Actor = actor,
            CreatedAt = now, ResultJson = Serialize(result), Status = result.Status, ReviewState = AiReviewState.Unreviewed
        };
        Runs.Add(row);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        AiTelemetry.Event("BillingReconciliationCompleted");
        if (result.Status == AiComparisonStatus.DiscrepancyDetected) AiTelemetry.Event("BillingDiscrepancyDetected");
        if (result.Status == AiComparisonStatus.IncompleteCoverage) AiTelemetry.Event("BillingCoverageIncomplete");
        logger.LogInformation("AI reconciliation {RunId} completed with {Outcome}", id, result.Status);
        return new(id, now, actor, query, result, row.ReviewState);
    }

    public async Task<AiReconciliationRun[]> RunsAsync(AiReconciliationListQuery filter, CancellationToken ct)
    {
        var rows = Runs.AsNoTracking().AsQueryable();
        if (filter.Provider is not null) rows = rows.Where(x => x.Provider == filter.Provider);
        if (filter.Organization is not null) rows = rows.Where(x => x.Organization == filter.Organization);
        if (filter.Project is not null) rows = rows.Where(x => x.Project == filter.Project);
        if (filter.Model is not null) rows = rows.Where(x => x.Model == filter.Model);
        if (filter.Operation is not null) rows = rows.Where(x => x.Operation == filter.Operation);
        if (filter.Status.HasValue) rows = rows.Where(x => x.Status == filter.Status);
        if (filter.From.HasValue) rows = rows.Where(x => x.ToExclusive > filter.From);
        if (filter.ToExclusive.HasValue) rows = rows.Where(x => x.From < filter.ToExclusive);
        return (await rows.OrderByDescending(x => x.CreatedAt).ThenByDescending(x => x.Id)
            .Skip((filter.Page - 1) * 20).Take(20).ToListAsync(ct)).Select(ToRun).ToArray();
    }

    public async Task<AiReconciliationDetail?> DetailAsync(Guid id, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var run = await Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id, ct);
        if (run is null) return null;
        var reviews = await Reviews.AsNoTracking().Where(x => x.RunId == id).ToListAsync(ct);
        var byId = reviews.ToDictionary(x => x.Id);
        var history = new List<AiReconciliationReview>();
        for (var next = run.LastReviewId; next is { } key; next = byId[key].PreviousReviewId)
            history.Add(ToReview(byId[key]));
        await transaction.CommitAsync(ct);
        return new(ToRun(run), history.ToArray());
    }

    public async Task<AiReconciliationReview> ReviewAsync(Guid id, AiReviewCommand command, string actor, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var run = await Runs.FromSqlInterpolated($"SELECT * FROM ai_reconciliation_runs WHERE \"Id\" = {id} FOR UPDATE")
            .SingleOrDefaultAsync(ct) ?? throw Fault("Звірку не знайдено.", 404);
        if (run.LastReviewId != command.PreviousReviewId)
            throw Fault("Стан розгляду змінився. Оновіть звірку.", 409);
        if (!AiReconciliationComparison.CanReview(run.Status) || !AiReconciliationComparison.CanTransition(run.ReviewState, command.State))
            throw Fault("Цей перехід стану розгляду недоступний.", 409);
        var review = new AiReconciliationReviewRow
        {
            Id = Guid.NewGuid(), RunId = id, PreviousReviewId = run.LastReviewId, CreatedAt = clock.UtcNow, Actor = actor,
            Previous = run.ReviewState, State = command.State, Cause = command.Cause, Confirmed = command.Confirmed,
            Reason = command.Reason, Evidence = command.Evidence
        };
        Reviews.Add(review);
        run.LastReviewId = review.Id;
        run.ReviewState = review.State;
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        AiTelemetry.Event("BillingDiscrepancyReviewed");
        logger.LogInformation("AI reconciliation {RunId} review {ReviewId} changed state to {State}", id, review.Id, review.State);
        return ToReview(review);
    }

    private IQueryable<AiBillingImportRow> Intersections(string provider, string organization, string? project, DateOnly from, DateOnly to)
    {
        var key = project ?? "";
        return Imports.AsNoTracking().Where(x => x.Active && x.Provider == provider && x.Organization == organization &&
            x.ProjectKey == key && x.From < to && x.ToExclusive > from);
    }

    private async Task<AiLocalReconciliation> AggregateAsync(AiReconciliationQuery query, DateTimeOffset now, CancellationToken ct)
    {
        var from = new DateTimeOffset(query.From.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var to = new DateTimeOffset(query.ToExclusive.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var settings = await AssistantStore.ReadSettingsAsync(db, assistant.Value, ct);
        var stale = now.AddMinutes(-settings.Spending.StaleMinutes);
        var rows = db.AiUsageRecords.AsNoTracking().Where(x =>
            (x.Provider == query.Provider && x.DispatchedAt >= from && x.DispatchedAt < to) ||
            (x.Provider == null && x.StartedAt >= from && x.StartedAt < to));
        if (query.Model is not null) rows = rows.Where(x => (x.ReturnedModel ?? x.Model) == query.Model);
        if (query.Operation is not null) rows = rows.Where(x => x.Operation == query.Operation);
        return await rows.GroupBy(_ => 1).Select(g => new AiLocalReconciliation(
            g.Any(x => x.Provider != null && x.EstimatedCostUsd != null)
                ? g.Sum(x => x.Provider != null ? x.EstimatedCostUsd : null) : null,
            g.Count(),
            g.Count(x => x.Provider == null || x.EstimatedCostUsd == null || x.PricingQuoteJson == null),
            g.Count(x => x.InputTokens == null || x.OutputTokens == null),
            g.Count(x => x.Provider != null && x.EstimatedCostUsd == null &&
                ((x.BudgetResolutionAction == "AcceptUncertainty" && x.LateAdjustmentJson == null) ||
                    (x.BudgetResolutionAction == null && (x.CompletedAt != null || x.DispatchedAt <= stale)))),
            g.Count(x => x.Provider == null),
            g.Sum(x => x.Provider != null && x.EstimatedCostUsd == null && x.BudgetResolutionAction == null &&
                x.CompletedAt == null && x.DispatchedAt > stale ? x.ReservationUsd : null) ?? 0,
            g.Sum(x => x.Provider != null && x.EstimatedCostUsd == null &&
                ((x.BudgetResolutionAction == "AcceptUncertainty" && x.LateAdjustmentJson == null) ||
                    (x.BudgetResolutionAction == null && (x.CompletedAt != null || x.DispatchedAt <= stale))) ? x.ReservationUsd : null) ?? 0,
            g.Sum(x => (x.BudgetAdjustmentUsd ?? 0) + (x.LateAdjustmentUsd ?? 0)),
            g.Count(x => x.Provider != null && x.PricingQuoteJson == null),
            g.Count(x => x.Provider != null && x.PricingQuoteJson != null && x.CompletedAt != null &&
                x.InputTokens != null && x.OutputTokens != null && x.EstimatedCostUsd == null)))
            .SingleOrDefaultAsync(ct) ?? new(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }

    private static AiReconciliationRun ToRun(AiReconciliationRunRow row) =>
        new(row.Id, row.CreatedAt, row.Actor, new(row.From, row.ToExclusive, row.Organization, row.Project,
            row.Provider, row.Model, row.Operation), Deserialize<AiReconciliationResult>(row.ResultJson), row.ReviewState);
    private static AiReconciliationReview ToReview(AiReconciliationReviewRow row) =>
        new(row.Id, row.CreatedAt, row.Actor, row.Previous, row.State, row.Cause, row.Confirmed, row.Reason, row.Evidence);
    private static string Serialize<T>(T input) => JsonSerializer.Serialize(input, AiBillingImport.Json);
    private static T Deserialize<T>(string json) => JsonSerializer.Deserialize<T>(json, AiBillingImport.Json)!;
    private static AssistantException Fault(string message, int status = 400) => new("AiReconciliation", message, status);
}

