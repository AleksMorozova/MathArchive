using System.Text.Json;
using Microsoft.Extensions.Options;
using MathArchive.Application.Assistant;
using MathArchive.Application.Ai;
using MathArchive.Application.Common;
using MathArchive.Domain.AiUsage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Infrastructure.Persistence;

public sealed partial class AiUsageRepository(MathArchiveDbContext dbContext, IServiceScopeFactory scopes,
    ILogger<AiUsageRepository> logger, IClock clock) : IAiUsageRepository, IAiAttemptRepository, IAiBudgetRepository, IAiObservabilityRepository
{
    public async Task<bool> PrepareAsync(AiUsageRecord attempt, decimal? dailyLimit, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("admission", attempt.Operation, attempt.Id);
        if (attempt.Status != AiRequestStatus.Prepared || attempt.Provider is null ||
            (dailyLimit.HasValue && !attempt.ReservationUsd.HasValue) || attempt.ReservationUsd < 0)
            throw new ArgumentException("Invalid prepared AI attempt.", nameof(attempt));

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var periodDay = AiBudgetSettings.UtcDay(attempt.StartedAt);
        await LockBudgetMonthAsync(db, periodDay, ct);
        if (attempt.BudgetScope is not null)
        {
            var defaults = scope.ServiceProvider.GetRequiredService<IOptions<AssistantOptions>>().Value;
            var settings = await Assistant.AssistantStore.ReadSettingsAsync(db, defaults, ct);
            if (dailyLimit.HasValue) dailyLimit = settings.DailyBudgetUsd;
            var policies = settings.Spending.Applicable(AiBudgetSettings.ScopeFor(attempt.Operation));
            foreach (var policy in policies.Where(p => p.Mode == AiBudgetMode.Hard))
            {
                if (policy.LimitUsd == 0)
                {
                    AiTelemetry.Event("hard_exhausted", attempt.Operation, policy.Scope);
                    return false;
                }
                if (attempt.ReservationUsd is not decimal reservation)
                {
                    AiTelemetry.Event(attempt.InputRateUsd is null ? "missing_pricing" : "missing_envelope", attempt.Operation, policy.Scope);
                    return false;
                }
                var totals = await BudgetTotalsAsync(db, policy.Scope, policy.Period, periodDay,
                    attempt.StartedAt, settings.Spending.StaleMinutes, ct);
                if (totals.CommittedUsd + reservation > policy.LimitUsd)
                {
                    AiTelemetry.Event("hard_exhausted", attempt.Operation, policy.Scope);
                    return false;
                }
            }
        }

        if (dailyLimit is decimal legacyLimit && attempt.ReservationUsd is decimal amount &&
            !await Assistant.AssistantStore.ReserveAsync(db, periodDay, amount, legacyLimit, ct))
        {
            AiTelemetry.Event("shared_daily_exhausted", attempt.Operation);
            return false;
        }

        db.AiUsageRecords.Add(attempt);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        AiTelemetry.Event("admitted", attempt.Operation, AiBudgetSettings.ScopeFor(attempt.Operation));
        return true;
    }

    public async Task<bool> MarkDispatchedAsync(Guid id, DateTimeOffset at, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        return await db.AiUsageRecords.Where(x => x.Id == id && x.Provider != null && x.Status == AiRequestStatus.Prepared)
            .ExecuteUpdateAsync(update => update.SetProperty(x => x.Status, AiRequestStatus.Dispatched)
                .SetProperty(x => x.DispatchedAt, at), ct) == 1;
    }

    public async Task<bool> FinalizeAsync(Guid id, AiAttemptCompletion completion, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("settlement", correlation: id);
        if (completion.Status is not (AiRequestStatus.Succeeded or AiRequestStatus.Failed
            or AiRequestStatus.Cancelled or AiRequestStatus.TimedOut))
            throw new ArgumentException("A terminal AI execution outcome is required.", nameof(completion));

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var budget = await db.AiUsageRecords.Where(x => x.Id == id)
            .Select(x => new { x.StartedAt, x.ReservationDay, x.ReservationUsd, x.BudgetScope }).SingleOrDefaultAsync(ct);
        if (budget is null) return false;
        await LockBudgetMonthAsync(db, AiBudgetSettings.UtcDay(budget.StartedAt), ct);
        if (completion.EvidenceId is Guid evidenceId && await db.AiUsageRecords.AnyAsync(
                x => x.Id == id && x.SettlementEvidenceId == evidenceId, ct))
            return true;
        var usage = completion.Usage;
        var updated = await db.AiUsageRecords.Where(x => x.Id == id && x.Provider != null && x.Status == AiRequestStatus.Dispatched && x.BudgetResolutionAction == null)
            .ExecuteUpdateAsync(update => update
                .SetProperty(x => x.Status, completion.Status)
                .SetProperty(x => x.CompletedAt, completion.CompletedAt)
                .SetProperty(x => x.DurationMilliseconds, completion.DurationMs)
                .SetProperty(x => x.ProviderDurationMs, completion.ProviderDurationMs)
                .SetProperty(x => x.InputTokens, usage.Input)
                .SetProperty(x => x.OutputTokens, usage.Output)
                .SetProperty(x => x.TotalTokens, usage.Total)
                .SetProperty(x => x.ReturnedModel, usage.ReturnedModel)
                .SetProperty(x => x.ProviderRequestId, usage.ProviderRequestId)
                .SetProperty(x => x.HttpStatusCode, usage.HttpStatus)
                .SetProperty(x => x.EstimatedCostUsd, completion.CalculatedCost)
                .SetProperty(x => x.PricingResultJson, completion.PricingResultJson)
                .SetProperty(x => x.ErrorType, completion.Error)
                .SetProperty(x => x.SettlementEvidenceId, completion.EvidenceId), ct);
        if (updated != 1)
        {
            if (await PreserveLateEvidenceAsync(db, id, completion, ct))
            {
                await transaction.CommitAsync(ct);
                AiTelemetry.Event("late_evidence");
            }
            else AiTelemetry.Event("settlement_conflict");
            return false;
        }

        if (UsesLegacyDailyProjection(budget.BudgetScope) &&
            budget.ReservationDay is DateOnly day && budget.ReservationUsd is decimal reserved &&
            completion.CalculatedCost is decimal cost)
        {
            var settled = await db.Set<MathArchive.Domain.Assistant.AiDailySpend>().Where(x => x.Day == day)
                .ExecuteUpdateAsync(update => update.SetProperty(x => x.CommittedUsd, x => x.CommittedUsd - reserved + cost), ct);
            if (settled != 1) throw new InvalidOperationException("AI budget reservation is missing.");
        }

        await transaction.CommitAsync(ct);
        AiTelemetry.Event("provider_" + completion.Status.ToString().ToLowerInvariant());
        return true;
    }

    private static async Task<bool> PreserveLateEvidenceAsync(MathArchiveDbContext db, Guid id,
        AiAttemptCompletion completion, CancellationToken ct)
    {
        if (completion.Usage.Details?.Invalid == true || completion.Usage.Input is < 0 || completion.Usage.Output is < 0 ||
            (completion.Usage.Input is null && completion.Usage.Output is null &&
                string.IsNullOrWhiteSpace(completion.Usage.ProviderRequestId)))
            return false;

        var candidates = db.AiUsageRecords.Where(x => x.Id == id && x.Provider == "OpenAI" &&
            x.DispatchedAt != null && x.BudgetResolutionAction != null);
        var resolution = await candidates.Select(x => new { x.BudgetResolutionAction, x.BudgetResolutionJson,
            x.LateEvidenceJson, x.LateEvidenceAmendmentJson, x.LateEvidenceConflictJson }).SingleOrDefaultAsync(ct);
        if (resolution is null) return false;
        using var audit = JsonDocument.Parse(resolution.BudgetResolutionJson!);
        var retained = audit.RootElement.GetProperty("retainedUsd").GetDecimal();
        bool? conflict = resolution.BudgetResolutionAction != nameof(AiBudgetResolutionAction.AcceptUncertainty) &&
            completion.CalculatedCost is decimal cost ? cost != retained : null;
        using var pricing = completion.PricingResultJson is null ? null : JsonDocument.Parse(completion.PricingResultJson);
        var result = pricing is not null && pricing.RootElement.TryGetProperty("result", out var element) ? element : (JsonElement?)null;
        var evidence = new LateObservation(completion.CompletedAt, completion.Status.ToString(), completion.Usage,
            completion.CalculatedCost, completion.ProviderDurationMs, conflict, retained, result, completion.EvidenceId);
        if (resolution.LateEvidenceJson is null)
            return await candidates.ExecuteUpdateAsync(s => s.SetProperty(x => x.LateEvidenceJson,
                JsonSerializer.Serialize(evidence, EvidenceJson)), ct) == 1;

        var original = ReadLateObservation(resolution.LateEvidenceJson);
        var amendments = ReadLateObservations(resolution.LateEvidenceAmendmentJson);
        var conflicts = ReadLateObservations(resolution.LateEvidenceConflictJson);
        if (amendments.Concat(conflicts).Prepend(original).Any(e => SameObservation(e, evidence))) return false;
        var previous = amendments.LastOrDefault() ?? original;
        var correlated = !string.IsNullOrWhiteSpace(previous.Observed.ProviderRequestId) &&
            previous.Observed.ProviderRequestId == evidence.Observed.ProviderRequestId;
        if (!correlated || Contradicts(previous, evidence))
        {
            var json = JsonSerializer.Serialize(conflicts.Append(evidence), EvidenceJson);
            return await candidates.ExecuteUpdateAsync(s => s.SetProperty(x => x.LateEvidenceConflictJson, json), ct) == 1;
        }
        // Preserve the original and all earlier improvements. A whole result
        // may replace the effective view only when it adds compatible evidence.
        if (evidence.Completeness <= previous.Completeness || !Retains(previous, evidence)) return false;
        var amendment = JsonSerializer.Serialize(amendments.Append(evidence), EvidenceJson);
        return await candidates.ExecuteUpdateAsync(s => s.SetProperty(x => x.LateEvidenceAmendmentJson, amendment), ct) == 1;
    }

    private sealed record LateObservation(DateTimeOffset CompletedAt, string Outcome, ObservedAiUsage Observed,
        decimal? CalculatedCost, long? ProviderDurationMs, bool? Conflict, decimal Retained, JsonElement? Pricing, Guid? EvidenceId)
    {
        public string Classification => Completeness switch { 3 => "Priceable", 2 => "Complete", 1 => "Partial", _ => "Missing" };
        internal int Completeness => Observed.Input.HasValue && Observed.Output.HasValue ? CalculatedCost.HasValue ? 3 : 2 :
            Observed.Input.HasValue || Observed.Output.HasValue ? 1 : 0;
    }

    private static LateObservation ReadLateObservation(string json) =>
        JsonSerializer.Deserialize<LateObservation>(json, EvidenceJson)!;

    private static LateObservation[] ReadLateObservations(string? json) =>
        json is null ? [] : JsonSerializer.Deserialize<LateObservation[]>(json, EvidenceJson)!;

    private static bool SameObservation(LateObservation a, LateObservation b) =>
        (a.EvidenceId.HasValue && a.EvidenceId == b.EvidenceId) ||
        (a.Observed == b.Observed && a.CalculatedCost == b.CalculatedCost && a.Outcome == b.Outcome);

    private static bool Contradicts(LateObservation a, LateObservation b)
    {
        var x = a.Observed;
        var y = b.Observed;
        return Disagrees(x.Input, y.Input) || Disagrees(x.Output, y.Output) || Disagrees(x.Total, y.Total) ||
            Disagrees(a.CalculatedCost, b.CalculatedCost) ||
            (x.Details?.ServiceTier is { } oldTier && y.Details?.ServiceTier is { } newTier && oldTier != newTier) ||
            (x.ReturnedModel != null && y.ReturnedModel != null &&
                !string.Equals(x.ReturnedModel, y.ReturnedModel, StringComparison.OrdinalIgnoreCase)) ||
            Counters(x).Zip(Counters(y)).Any(pair => Disagrees(pair.First, pair.Second));
    }

    private static bool Retains(LateObservation a, LateObservation b) =>
        (!a.Observed.Total.HasValue || b.Observed.Total.HasValue) &&
        (a.Observed.ReturnedModel == null || b.Observed.ReturnedModel != null) &&
        (a.Observed.Details?.ServiceTier == null || b.Observed.Details?.ServiceTier != null) &&
        Counters(a.Observed).Zip(Counters(b.Observed)).All(pair => !pair.First.HasValue || pair.Second.HasValue);

    private static int?[] Counters(ObservedAiUsage usage) =>
        [usage.Details?.CachedInput, usage.Details?.Reasoning, usage.Details?.TextInput, usage.Details?.ImageInput,
            usage.Details?.TextOutput, usage.Details?.ImageOutput, usage.Details?.CacheWrite];

    private static bool Disagrees<T>(T? a, T? b) where T : struct =>
        a.HasValue && b.HasValue && !EqualityComparer<T>.Default.Equals(a.Value, b.Value);

    public async Task<AiUsageSummaryData> GetSummaryAsync(AiUsageQuery query, CancellationToken cancellationToken)
    {
        var records = ApplyFilters(dbContext.AiUsageRecords.AsNoTracking(), query);
        var accounting = await GetAccountingAsync(records, cancellationToken, await StaleMinutesAsync(cancellationToken));
        var aggregate = await records.GroupBy(_ => 1).Select(group => new
        {
            Requests = group.Count(),
            Succeeded = group.Count(x => x.Status == AiRequestStatus.Succeeded),
            Failed = group.Count(x => x.Status == AiRequestStatus.Failed || x.Status == AiRequestStatus.Cancelled || x.Status == AiRequestStatus.TimedOut),
            InputTokens = group.Sum(x => (long?)x.InputTokens) ?? 0,
            OutputTokens = group.Sum(x => (long?)x.OutputTokens) ?? 0,
            TotalTokens = group.Sum(x => (long?)x.TotalTokens) ?? 0,
            PricedCount = group.Count(x => x.EstimatedCostUsd.HasValue),
            Cost = group.Sum(x => x.EstimatedCostUsd),
            AverageDuration = group.Average(x => (decimal?)x.DurationMilliseconds)
        }).SingleOrDefaultAsync(cancellationToken);

        return aggregate is null
            ? new AiUsageSummaryData(0, 0, 0, 0, 0, 0, null, null)
            : new AiUsageSummaryData(aggregate.Requests, aggregate.Succeeded,
                aggregate.Failed, aggregate.InputTokens, aggregate.OutputTokens, aggregate.TotalTokens,
                aggregate.PricedCount == 0 ? null : aggregate.Cost, aggregate.AverageDuration) { Accounting = accounting };
    }

    public async Task<AiUsageBreakdown> GetBreakdownAsync(AiUsageQuery query, CancellationToken cancellationToken)
    {
        var records = ApplyFilters(dbContext.AiUsageRecords.AsNoTracking(), query);
        var days = await records.GroupBy(x => x.StartedAt.Date)
            .Select(g => new { Date = g.Key, Requests = g.Count(), Cost = g.Any(x => x.EstimatedCostUsd != null) ? g.Sum(x => x.EstimatedCostUsd) : null })
            .OrderBy(row => row.Date).ToListAsync(cancellationToken);
        var operations = await GroupUsageAsync(records.GroupBy(x => x.Operation), cancellationToken);
        var models = await GroupUsageAsync(records.GroupBy(x => x.Model), cancellationToken);
        return new(days.Select(x => new AiUsageBucket(x.Date.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture), x.Requests, x.Cost)).ToArray(),
            operations.OrderBy(x => x.Label, StringComparer.Ordinal).ToArray(),
            models.OrderBy(x => x.Label, StringComparer.Ordinal).ToArray());
    }

    private static Task<List<AiUsageBucket>> GroupUsageAsync(IQueryable<IGrouping<string, AiUsageRecord>> groups,
        CancellationToken cancellationToken) =>
        groups.Select(g => new AiUsageBucket(g.Key, g.Count(),
            g.Any(x => x.EstimatedCostUsd != null) ? g.Sum(x => x.EstimatedCostUsd) : null)).ToListAsync(cancellationToken);

    public async Task<AiCostRecalculationResult> RecalculateMissingCostsAsync(
        IOpenAiUsageCostCalculator calculator, CancellationToken cancellationToken)
    {
        var updated = 0;
        var skipped = 0;
        var estimatedAt = clock.UtcNow;
        var candidates = dbContext.AiUsageRecords.AsNoTracking().Where(x => x.Provider == null && x.EstimatedCostUsd == null);
        var records = await candidates.ToListAsync(cancellationToken);
        foreach (var record in records)
        {
            var operation = OpenAiOperations.For(record.Operation);
            var supported = record.Operation is "RouterAgent" or "TutorAgent" or "ExerciseAgent" or "VerifierAgent" or
                "Embedding" or "IndexEmbedding" or "IndexVision" or "MaterialAnalysis";
            var tariff = supported && (record.InputTokens > 0 || record.OutputTokens > 0)
                ? calculator.Resolve(record.Model, operation, estimatedAt) : null;
            // Legacy counters have no cache split. This uses current standard rates.
            var observed = new ObservedAiUsage(record.InputTokens, record.OutputTokens, record.TotalTokens);
            var estimated = OpenAiUsageCostCalculator.PriceObserved(tariff is null ? null : tariff with { CachedInput = null },
                operation, observed);
            if (estimated.CostUsd is decimal amount)
            {
                var provenance = JsonSerializer.Serialize(new
                {
                    source = "CurrentStandardRates", estimatedAt, observed, result = estimated,
                    configuredTariff = tariff
                }, EvidenceJson);
                updated += await candidates.Where(x => x.Id == record.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.EstimatedCostUsd, amount)
                        .SetProperty(x => x.LegacyEstimateJson, provenance), cancellationToken);
            }
            else skipped++;
        }
        return new AiCostRecalculationResult(updated, skipped);
    }

    public async Task<PagedResult<AiUsageItem>> GetHistoryAsync(AiUsageQuery query, CancellationToken cancellationToken)
    {
        var records = ApplyFilters(dbContext.AiUsageRecords.AsNoTracking(), query);
        var staleBefore = DateTimeOffset.UtcNow.AddMinutes(-await StaleMinutesAsync(cancellationToken));
        var totalCount = await records.CountAsync(cancellationToken);
        var items = await records.OrderByDescending(x => x.StartedAt).ThenByDescending(x => x.Id)
            .Skip((query.Page - 1) * query.PageSize).Take(query.PageSize)
            .Select(x => new AiUsageItem(x.Id, x.StartedAt, x.Operation, x.Model, x.Status, x.InputTokens,
                x.OutputTokens, x.TotalTokens, x.DurationMilliseconds, x.EstimatedCostUsd)
            {
                Provider = x.Provider, ReturnedModel = x.ReturnedModel, ProviderRequestId = x.ProviderRequestId,
                ParentRequestId = x.RequestId, ReservedUsd = x.ReservationUsd,
                BudgetResolutionAction = x.BudgetResolutionAction, BudgetAdjustmentUsd = x.BudgetAdjustmentUsd,
                ProviderDurationMs = x.ProviderDurationMs, AttemptNumber = x.AttemptNumber, DispatchedAt = x.DispatchedAt,
                RepeatReason = x.RepeatReason, LateEvidenceJson = x.LateEvidenceJson, LateAdjustmentJson = x.LateAdjustmentJson,
                LateEvidenceAmendmentJson = x.LateEvidenceAmendmentJson, LateEvidenceConflictJson = x.LateEvidenceConflictJson,
                PendingCompletionJson = x.PendingCompletionJson, LegacyEstimateJson = x.LegacyEstimateJson,
                PendingCompletionRetryAt = x.PendingCompletionRetryAt,
                PricingQuoteJson = x.PricingQuoteJson, PricingResultJson = x.PricingResultJson,
                CostStatus = x.LegacyEstimateJson != null ? "LegacyCurrentEstimate" :
                    x.Provider == null || (x.PricingQuoteJson == null && x.EstimatedCostUsd != null) ? "Legacy" : x.EstimatedCostUsd != null ? "Calculated" :
                    x.CompletedAt == null ? "Pending" : x.InputTokens == null || x.OutputTokens == null ? "MissingUsage" : "Unpriced",
                Unresolved = x.Provider != null && x.EstimatedCostUsd == null && ((x.BudgetResolutionAction == AcceptedUncertainty && x.LateAdjustmentJson == null) ||
                    (x.BudgetResolutionAction == null && (x.CompletedAt != null || (x.DispatchedAt ?? x.StartedAt) <= staleBefore)))
            })
            .ToListAsync(cancellationToken);
        return new PagedResult<AiUsageItem>(items, query.Page, query.PageSize, totalCount,
            (int)Math.Ceiling(totalCount / (double)query.PageSize));
    }

    private async Task<int> StaleMinutesAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var defaults = scope.ServiceProvider.GetRequiredService<IOptions<AssistantOptions>>().Value;
        var settings = await Assistant.AssistantStore.ReadSettingsAsync(dbContext, defaults, ct);
        return settings.Spending.StaleMinutes;
    }

    public static async Task<AiAccountingTotals> GetAccountingAsync(IQueryable<AiUsageRecord> records, CancellationToken ct, int staleMinutes = 15)
    {
        var staleBefore = DateTimeOffset.UtcNow.AddMinutes(-staleMinutes);
        return await records.GroupBy(x => 1).Select(g => new AiAccountingTotals(
            g.Count(x => x.Provider != null && (x.PricingQuoteJson != null || x.CompletedAt == null)),
            g.Count(x => x.PricingQuoteJson != null && x.EstimatedCostUsd != null),
            g.Any(x => x.PricingQuoteJson != null && x.EstimatedCostUsd != null)
                ? g.Sum(x => x.PricingQuoteJson == null ? null : x.EstimatedCostUsd) : null,
            g.Sum(x => x.Provider != null && x.EstimatedCostUsd == null &&
                (x.BudgetResolutionAction == null || (x.BudgetResolutionAction == AcceptedUncertainty && x.LateAdjustmentJson == null)) ? x.ReservationUsd : null) ?? 0,
            g.Count(x => x.Provider != null && x.CompletedAt == null && x.BudgetResolutionAction == null),
            g.Count(x => x.Provider != null && x.EstimatedCostUsd == null &&
                ((x.BudgetResolutionAction == AcceptedUncertainty && x.LateAdjustmentJson == null) || (x.BudgetResolutionAction == null &&
                    (x.CompletedAt != null || (x.DispatchedAt ?? x.StartedAt) <= staleBefore)))),
            g.Count(x => x.Provider != null && x.CompletedAt != null && (x.InputTokens == null || x.OutputTokens == null)),
            g.Count(x => x.Provider != null && x.CompletedAt != null && x.InputTokens != null &&
                x.OutputTokens != null && x.EstimatedCostUsd == null),
            g.Count(x => x.Provider == null || (x.PricingQuoteJson == null && x.CompletedAt != null)))).SingleOrDefaultAsync(ct)
            ?? new(0, 0, null, 0, 0, 0, 0, 0, 0);
    }

    private static IQueryable<AiUsageRecord> ApplyFilters(IQueryable<AiUsageRecord> records, AiUsageQuery query)
    {
        if (query.From.HasValue) records = records.Where(x => x.StartedAt >= query.From.Value);
        if (query.To.HasValue) records = records.Where(x => x.StartedAt < query.To.Value);
        if (query.IndexedMaterialId is Guid material)
            records = records.Where(x => x.MaterialId == material && (x.Operation == "IndexEmbedding" || x.Operation == "IndexVision"));
        if (query.RequestId is not null) records = records.Where(x => x.RequestId == query.RequestId);
        if (query.Status.HasValue) records = records.Where(x => x.Status == query.Status.Value);
        if (!string.IsNullOrWhiteSpace(query.Model))
        {
            var model = query.Model.ToLower();
            records = records.Where(x => x.Model.Trim().ToLower() == model);
        }
        if (!string.IsNullOrWhiteSpace(query.Operation))
        {
            var operation = query.Operation.ToLower();
            records = records.Where(x => x.Operation.Trim().ToLower() == operation);
        }
        return records;
    }
}
