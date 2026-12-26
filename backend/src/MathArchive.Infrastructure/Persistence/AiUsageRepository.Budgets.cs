using System.Text.Json;
using MathArchive.Application.Ai;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace MathArchive.Infrastructure.Persistence;

public sealed partial class AiUsageRepository
{
    private const string AcceptedUncertainty = nameof(AiBudgetResolutionAction.AcceptUncertainty);

    // The single resource key per UTC month covers all applicable day, month and scope combinations.
    // Always acquire it before writing an attempt or the legacy counter. No provider work runs under this lock.
    private static async Task LockBudgetMonthAsync(MathArchiveDbContext db, DateOnly day, CancellationToken ct)
    {
        using var wait = AiTelemetry.Measure("budget_lock");
        await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(12004, {day.Year * 100 + day.Month})", ct);
    }

    private static bool UsesLegacyDailyProjection(string? scope) =>
        scope is null or nameof(AiBudgetScope.Assistant) or nameof(AiBudgetScope.Indexing);

    private static (DateOnly From, DateOnly To) Bounds(DateOnly day, AiBudgetPeriod period) =>
        period == AiBudgetPeriod.Daily ? (day, day.AddDays(1)) :
        (AiBudgetSettings.Month(day), AiBudgetSettings.Month(day).AddMonths(1));

    private static async Task<AiBudgetTotals> BudgetTotalsAsync(MathArchiveDbContext db, AiBudgetScope scope,
        AiBudgetPeriod period, DateOnly day, DateTimeOffset now, int staleMinutes, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("budget_projection");
        var (from, to) = Bounds(day, period);
        var start = new DateTimeOffset(from.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var end = new DateTimeOffset(to.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var stale = now.AddMinutes(-staleMinutes);
        var basis = db.AiUsageRecords.AsNoTracking().Where(x => x.StartedAt >= start && x.StartedAt < end);
        var scopeName = scope.ToString();
        var rows = scope == AiBudgetScope.Global ? basis : basis.Where(x =>
            x.BudgetScope == scopeName || (x.BudgetScope == null &&
            (scope == AiBudgetScope.Indexing ? x.Operation == "IndexVision" || x.Operation == "IndexEmbedding" :
             scope == AiBudgetScope.MaterialAnalysis ? x.Operation == "MaterialAnalysis" :
             scope == AiBudgetScope.Poster ? x.Operation == "ImagePosterTransformation" :
             x.Operation != "IndexVision" && x.Operation != "IndexEmbedding" && x.Operation != "MaterialAnalysis" &&
             x.Operation != "ImagePosterTransformation")));

        var totals = await rows.GroupBy(x => 1).Select(g => new AiBudgetTotals(
            g.Sum(x => x.LegacyEstimateJson == null ? x.EstimatedCostUsd : null) ?? 0,
            g.Sum(x => x.EstimatedCostUsd == null && x.BudgetResolutionAction == null &&
                x.CompletedAt == null && (x.DispatchedAt ?? x.StartedAt) > stale ? x.ReservationUsd : null) ?? 0,
            g.Sum(x => x.EstimatedCostUsd == null &&
                ((x.BudgetResolutionAction == AcceptedUncertainty && x.LateAdjustmentJson == null) || (x.BudgetResolutionAction == null &&
                (x.CompletedAt != null || (x.DispatchedAt ?? x.StartedAt) <= stale))) ? x.ReservationUsd : null) ?? 0,
            g.Sum(x => x.BudgetResolutionAction == nameof(AiBudgetResolutionAction.VerifiedUsage) || x.LateAdjustmentJson != null
                ? (x.ReservationUsd ?? 0) + (x.BudgetAdjustmentUsd ?? 0) + (x.LateAdjustmentUsd ?? 0) : null) ?? 0,
            g.Sum(x => (x.BudgetAdjustmentUsd ?? 0) + (x.LateAdjustmentUsd ?? 0)),
            0,
            g.Count(x => x.EstimatedCostUsd == null && (x.Provider == null || x.CompletedAt != null)),
            g.Count(x => x.ReservationUsd != null && x.EstimatedCostUsd > x.ReservationUsd))
        {
            LegacyCurrentEstimateUsd = g.Sum(x => x.LegacyEstimateJson != null ? x.EstimatedCostUsd : null) ?? 0
        }).SingleOrDefaultAsync(ct) ?? new(0, 0, 0, 0, 0, 0, 0, 0);

        if (scope != AiBudgetScope.Global) return totals;

        // Preserve older daily commitments whose child attempt could have been lost. Subtract only
        // commitments already represented by identifiable assistant/index reservations, never admin rows.
        var legacy = await db.Set<AiDailySpend>().Where(x => x.Day >= from && x.Day < to).AsNoTracking().ToListAsync(ct);
        var attributable = await basis.Where(x => x.ReservationDay != null &&
                (x.BudgetScope == null || x.BudgetScope == nameof(AiBudgetScope.Assistant) || x.BudgetScope == nameof(AiBudgetScope.Indexing)))
            .GroupBy(x => x.ReservationDay!.Value)
            .Select(g => new { Day = g.Key, Amount = g.Sum(x => (x.EstimatedCostUsd ?? x.ReservationUsd ?? 0) + (x.BudgetAdjustmentUsd ?? 0) + (x.LateAdjustmentUsd ?? 0)) })
            .ToDictionaryAsync(x => x.Day, x => x.Amount, ct);
        var residuals = legacy.Select(counter => (counter.Day,
            Usd: Math.Max(0, counter.CommittedUsd - attributable.GetValueOrDefault(counter.Day))))
            .Where(entry => entry.Usd > 0).ToArray();
        if (residuals.Length == 0) return totals;
        // Before durable attempts, these successful stages were written only by the
        // assistant audit after the shared counter had settled. Failed stages can
        // carry a retained ceiling. Admin operations used a different writer.
        var settledLegacy = await basis.Where(x => x.Provider == null && x.ReservationDay == null &&
                x.AdminId == null && x.Status == AiRequestStatus.Succeeded &&
                x.LegacyEstimateJson == null && x.EstimatedCostUsd > 0 &&
                (x.Operation == "RouterAgent" || x.Operation == "TutorAgent" || x.Operation == "ExerciseAgent" ||
                 x.Operation == "VerifierAgent" || x.Operation == "Embedding" || x.Operation == "IndexVision"))
            .GroupBy(x => x.StartedAt.Date)
            .Select(g => new { Day = g.Key, Amount = g.Sum(x => x.EstimatedCostUsd) ?? 0 })
            .ToDictionaryAsync(x => DateOnly.FromDateTime(x.Day), x => x.Amount, ct);
        decimal overlap = 0, uncertain = 0;
        foreach (var entry in residuals)
        {
            var residual = entry.Usd;
            var settled = settledLegacy.GetValueOrDefault(entry.Day);
            // If the whole successful cohort cannot fit, there is no reliable way
            // to partition the counter or infer a reservation day across midnight.
            if (settled <= residual)
            {
                overlap += settled;
                residual -= settled;
            }
            uncertain += residual;
        }
        return totals with { UnattributedUsd = uncertain, LegacyOverlapUsd = overlap };
    }

    public async Task<IReadOnlyList<AiBudgetView>> BudgetViewsAsync(DateOnly day, AiBudgetSettings settings, DateTimeOffset now, CancellationToken ct)
    {
        var views = new List<AiBudgetView>();
        await using var transaction = await dbContext.Database.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
        foreach (var scope in Enum.GetValues<AiBudgetScope>())
        foreach (var period in Enum.GetValues<AiBudgetPeriod>())
        {
            var policy = settings.Policies.SingleOrDefault(p => p.Scope == scope && p.Period == period)
                ?? new AiBudgetPolicy(scope, period, AiBudgetMode.Disabled, 0);
            var (from, to) = Bounds(day, period);
            var totals = await BudgetTotalsAsync(dbContext, scope, period, day, now, settings.StaleMinutes, ct);
            views.Add(AiBudgetView.Create(policy, from, to, totals, settings));
        }

        await transaction.CommitAsync(ct);
        return views;
    }

    public async Task<IReadOnlyList<AiBudgetCommitment>> CommitmentsAsync(int page, bool resolved, CancellationToken ct)
    {
        var rows = await dbContext.AiUsageRecords.AsNoTracking()
            .Where(x => x.Provider != null && x.EstimatedCostUsd == null && (x.BudgetResolutionAction != null) == resolved)
            .OrderByDescending(x => x.StartedAt).ThenByDescending(x => x.Id)
            .Skip((Math.Clamp(page, 1, 10000) - 1) * 20).Take(20)
            .Select(x => new { x.Id, x.RequestId, x.Operation, x.Model, x.ReservationUsd, x.BudgetScope,
                x.StartedAt, x.DispatchedAt, x.CompletedAt, x.Status, x.ProviderRequestId, x.ReturnedModel, x.ErrorType,
                x.BudgetResolutionAction, x.BudgetResolutionJson, x.LateEvidenceJson, x.LateAdjustmentJson,
                x.LateEvidenceAmendmentJson, x.LateEvidenceConflictJson, x.PendingCompletionJson, x.PendingCompletionRetryAt }).ToListAsync(ct);
        return rows.Select(x => new AiBudgetCommitment(x.Id, x.RequestId, x.Operation, x.Model, x.ReservationUsd,
            x.BudgetScope is null ? null : AiBudgetSettings.ScopeFor(x.Operation), x.StartedAt, x.DispatchedAt,
            x.CompletedAt, x.Status, x.ProviderRequestId, x.ReturnedModel, x.ErrorType,
            Enum.TryParse<AiBudgetResolutionAction>(x.BudgetResolutionAction, out var action) ? action : null,
            x.BudgetResolutionJson, x.LateEvidenceJson, x.LateAdjustmentJson,
            x.LateEvidenceAmendmentJson, x.LateEvidenceConflictJson, x.PendingCompletionJson, x.PendingCompletionRetryAt)).ToArray();
    }

    public async Task<bool> ApplyLateAdjustmentAsync(Guid id, AiLateAdjustmentInput input, string admin, DateTimeOffset now, CancellationToken ct)
    {
        if (!input.IsValid() || string.IsNullOrWhiteSpace(admin))
            throw new ArgumentException("Reason, evidence and administrator are required.");
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var started = await db.AiUsageRecords.Where(x => x.Id == id).Select(x => (DateTimeOffset?)x.StartedAt).SingleOrDefaultAsync(ct);
        if (started is null) return false;
        await LockBudgetMonthAsync(db, AiBudgetSettings.UtcDay(started.Value), ct);
        var candidates = db.AiUsageRecords.Where(x => x.Id == id && x.BudgetResolutionAction != null &&
            x.LateEvidenceJson != null && x.LateAdjustmentJson == null);
        var row = await candidates.AsNoTracking().SingleOrDefaultAsync(ct);
        if (row is null) return false;
        var late = ReadLateObservations(row.LateEvidenceAmendmentJson).LastOrDefault() ?? ReadLateObservation(row.LateEvidenceJson!);
        if (late.Completeness != 3 || late.CalculatedCost is not decimal cost || cost < 0) return false;
        var retained = (row.ReservationUsd ?? 0) + (row.BudgetAdjustmentUsd ?? 0);
        var delta = cost - retained;
        var history = JsonSerializer.Serialize(new
        {
            admin, at = now, attemptId = id, action = "AcceptLateEvidence", priorResolution = row.BudgetResolutionAction,
            reason = input.Reason.Trim(), evidence = input.Evidence.Trim(), previousRetainedUsd = retained,
            providerEvidenceId = late.EvidenceId, providerRequestId = late.Observed.ProviderRequestId,
            newRetainedUsd = cost, adjustmentUsd = delta
        }, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        if (await candidates.ExecuteUpdateAsync(set => set.SetProperty(x => x.LateAdjustmentUsd, delta)
            .SetProperty(x => x.LateAdjustmentJson, history), ct) != 1) return false;
        await AdjustLegacyCounterAsync(db, row, delta, ct);
        await tx.CommitAsync(ct);
        AiTelemetry.Event("late_adjustment", row.Operation);
        return true;
    }

    public async Task<bool> ResolveAsync(Guid id, AiBudgetResolutionInput input, string admin, DateTimeOffset now,
        AiBudgetSettings settings, CancellationToken ct)
    {
        if (!input.IsValid() || string.IsNullOrWhiteSpace(admin))
            throw new ArgumentException("A valid resolution and administrator are required.");
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var day = await db.AiUsageRecords.Where(x => x.Id == id).Select(x => (DateTimeOffset?)x.StartedAt)
            .SingleOrDefaultAsync(ct);
        if (day is null) return false;
        await LockBudgetMonthAsync(db, AiBudgetSettings.UtcDay(day.Value), ct);
        var row = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == id, ct);
        var cancel = input.Action == AiBudgetResolutionAction.CancelUndispatched;
        if (row.Provider is null || row.EstimatedCostUsd.HasValue || row.BudgetResolutionAction is not null ||
            (row.CompletedAt is null && (row.DispatchedAt ?? row.StartedAt) > now.AddMinutes(-settings.StaleMinutes)) ||
            (cancel ? row.Status != AiRequestStatus.Prepared || row.DispatchedAt != null : row.DispatchedAt == null))
            return false;

        var reserved = row.ReservationUsd ?? 0;
        var retained = input.Action == AiBudgetResolutionAction.AcceptUncertainty ? reserved : 0;
        if (input.Action == AiBudgetResolutionAction.VerifiedUsage)
        {
            var verified = AiAttemptAccounting.PriceResolution(row, input.VerifiedUsage!);
            if (verified?.CostUsd is not decimal amount ||
                verified.Status != "Calculated") return false;
            retained = amount;
        }

        var delta = retained - reserved;
        var audit = JsonSerializer.Serialize(new
        {
            admin, at = now, attemptId = id, previousState = row.Status.ToString(), action = input.Action.ToString(),
            reason = input.Reason.Trim(), evidence = input.Evidence?.Trim(),
            verifiedUsage = input.VerifiedUsage, reservedUsd = reserved, retainedUsd = retained, adjustmentUsd = delta
        }, new JsonSerializerOptions(JsonSerializerDefaults.Web));

        // Dispatch has its own conditional update. If it won after our read, the state predicate prevents a release.
        var updated = await db.AiUsageRecords.Where(x => x.Id == id && x.Status == row.Status &&
                x.DispatchedAt == row.DispatchedAt && x.EstimatedCostUsd == null && x.BudgetResolutionAction == null)
            .ExecuteUpdateAsync(update => update
                .SetProperty(x => x.BudgetResolutionAction, input.Action.ToString())
                .SetProperty(x => x.BudgetResolutionJson, audit)
                .SetProperty(x => x.BudgetAdjustmentUsd, delta)
                .SetProperty(x => x.CompletedAt, cancel ? now : row.CompletedAt)
                .SetProperty(x => x.Status, cancel ? AiRequestStatus.Cancelled : row.Status), ct);
        if (updated != 1) return false;

        await AdjustLegacyCounterAsync(db, row, delta, ct);
        await tx.CommitAsync(ct);
        AiTelemetry.Event("admin_resolution", row.Operation);
        return true;
    }
    private static async Task AdjustLegacyCounterAsync(MathArchiveDbContext db, AiUsageRecord row, decimal delta, CancellationToken ct)
    {
        if (delta == 0 || !UsesLegacyDailyProjection(row.BudgetScope) || row.ReservationDay is not DateOnly day) return;
        var settled = await db.Set<AiDailySpend>().Where(x => x.Day == day && x.CommittedUsd + delta >= 0)
            .ExecuteUpdateAsync(update => update.SetProperty(x => x.CommittedUsd, x => x.CommittedUsd + delta), ct);
        if (settled != 1) throw new InvalidOperationException("AI budget reservation is missing.");
    }
}
