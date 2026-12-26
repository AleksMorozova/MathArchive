using MathArchive.Application.Ai;
using MathArchive.Domain.Assistant;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Infrastructure.Persistence;

public sealed partial class AiUsageRepository
{
    public async Task<AiOperationalAnalysis> AnalyzeAsync(AiUsageQuery query, AiObservationOptions options, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("usage_dashboard");
        var now = DateTimeOffset.UtcNow;
        var to = (query.To ?? now).ToUniversalTime();
        var requestedFrom = (query.From ?? to.AddDays(-30)).ToUniversalTime();
        var from = requestedFrom < to.AddDays(-92) ? to.AddDays(-92) : requestedFrom;
        var stale = now.AddMinutes(-await StaleMinutesAsync(ct));
        var rows = await OperationAnalysisAsync(query, from, to, stale, ct);
        var prior = await OperationAnalysisAsync(query, from - (to - from), from, stale, ct);
        var total = rows.Single(x => x.Operation is null && x.Model is null);
        var latency = AiTelemetry.Snapshot();
        var warnings = AiAnomalies.Evaluate(total, prior.Single(x => x.Operation is null && x.Model is null),
            options, latency.FirstOrDefault(x => x.Stage == "budget_lock"));
        var indexRows = rows.Where(x => x.Model == null && x.Operation is "IndexEmbedding" or "IndexVision").ToArray();
        AiIndexReuse? reuse = null;
        if (query.Model is null && query.Status is null && query.Operation is null)
        {
            var indexed = await dbContext.Set<AssistantRequest>().Where(x => x.Intent == "Index" && x.CreatedAt >= from && x.CreatedAt < to)
                .GroupBy(x => 1).Select(g => new
                {
                    Runs = g.Count(),
                    Embeddings = g.Any(x => x.ReusedEmbeddings != null) ? g.Sum(x => x.ReusedEmbeddings) : null,
                    Text = g.Any(x => x.ReusedExtractedText != null) ? (int?)g.Count(x => x.ReusedExtractedText == true) : null
                }).SingleOrDefaultAsync(ct);
            reuse = new(indexed?.Runs ?? 0, indexed?.Embeddings, indexed?.Text,
                indexRows.SingleOrDefault(x => x.Operation == "IndexEmbedding")?.Dispatched ?? 0,
                indexRows.SingleOrDefault(x => x.Operation == "IndexVision")?.Dispatched ?? 0,
                indexRows.Any(x => x.Cost.HasValue) ? indexRows.Sum(x => x.Cost) : null,
                indexRows.Any(x => x.RepeatedCost.HasValue) ? indexRows.Sum(x => x.RepeatedCost) : null);
        }
        var gaugeSample = AiTelemetry.BudgetSampledAt;
        return new(from, to, from != requestedFrom, total, rows.Where(x => x.Operation != null && x.Model == null).ToArray(),
            rows.Where(x => x.Model != null).ToArray(), warnings, latency, reuse)
        {
            RuntimeSampledAt = now, BudgetGaugeSampledAt = gaugeSample,
            BudgetGaugeStale = AiTelemetry.IsBudgetSampleStale(gaugeSample, now)
        };
    }

    private Task<AiOperationAnalysis[]> OperationAnalysisAsync(AiUsageQuery query, DateTimeOffset from, DateTimeOffset to,
        DateTimeOffset stale, CancellationToken ct)
    {
        var model = query.Model?.Trim().ToLowerInvariant() ?? "";
        var operation = query.Operation?.Trim().ToLowerInvariant() ?? "";
        var status = query.Status?.ToString() ?? "";
        return dbContext.Database.SqlQuery<AiOperationAnalysis>($"""
            WITH attempts AS (
                SELECT operation, model, status, input_tokens, output_tokens, estimated_cost_usd AS cost,
                    "ReservationUsd" AS reserve, "DispatchedAt" IS NOT NULL AS sent, "ProviderDurationMs" AS latency,
                    "RepeatReason" IS NOT NULL AS repeated,
                    COALESCE("LateEvidenceAmendmentJson"->-1, "LateEvidenceJson") AS late,
                    "LateEvidenceConflictJson" IS NOT NULL AS competing_evidence, "LateAdjustmentJson" IS NOT NULL AS corrected,
                    ("PricingResultJson"->'observed'->'details'->>'cachedInput')::bigint AS cached,
                    ("PricingResultJson"->'result'->>'cacheSavingsUsd')::numeric AS savings,
                    "Provider" IS NOT NULL AND estimated_cost_usd IS NULL AND
                    (("BudgetResolutionAction" = 'AcceptUncertainty' AND "LateAdjustmentJson" IS NULL) OR ("BudgetResolutionAction" IS NULL AND
                        ("CompletedAt" IS NOT NULL OR COALESCE("DispatchedAt", started_at) <= {stale}))) AS unresolved,
                    "Provider" IS NOT NULL AND "CompletedAt" IS NOT NULL AS terminal
                FROM ai_usage_records WHERE started_at >= {from} AND started_at < {to}
                  AND ({model} = '' OR lower(btrim(model)) = {model})
                  AND ({operation} = '' OR lower(btrim(operation)) = {operation})
                  AND ({status} = '' OR status = {status})
            )
            SELECT operation AS "Operation", model AS "Model", count(*)::int AS "Attempts", count(*) FILTER (WHERE sent)::int AS "Dispatched",
                count(*) FILTER (WHERE sent AND status = 'Succeeded')::int AS "Succeeded",
                count(*) FILTER (WHERE sent AND status = 'Failed')::int AS "Failed",
                count(*) FILTER (WHERE sent AND status = 'Cancelled')::int AS "Cancelled",
                count(*) FILTER (WHERE sent AND status = 'TimedOut')::int AS "TimedOut",
                count(*) FILTER (WHERE unresolved)::int AS "Unresolved",
                count(*) FILTER (WHERE sent AND terminal AND (input_tokens IS NULL OR output_tokens IS NULL))::int AS "MissingUsage",
                count(*) FILTER (WHERE sent AND terminal AND cost IS NULL)::int AS "Unpriced",
                count(cost)::int AS "Priced", count(cost) FILTER (WHERE sent)::int AS "PricedDispatched",
                sum(cost) AS "Cost", sum(cost) FILTER (WHERE sent) AS "DispatchedCost",
                sum(cost) FILTER (WHERE sent AND status IN ('Failed','Cancelled','TimedOut')) AS "FailedCost",
                sum(cost) FILTER (WHERE sent AND status = 'Cancelled') AS "CancelledCost",
                sum(cost) FILTER (WHERE sent AND repeated) AS "RepeatedCost",
                sum(input_tokens) AS "Input", sum(output_tokens) AS "Output",
                count(*) FILTER (WHERE sent AND repeated)::int AS "Repeats", count(latency)::int AS "LatencySamples",
                percentile_cont(.5) WITHIN GROUP (ORDER BY latency::double precision) AS "P50Ms",
                percentile_cont(.95) WITHIN GROUP (ORDER BY latency::double precision) AS "P95Ms",
                percentile_cont(.99) WITHIN GROUP (ORDER BY latency::double precision) AS "P99Ms",
                count(*) FILTER (WHERE sent AND reserve IS NOT NULL AND cost IS NOT NULL)::int AS "ComparableReservations",
                sum(reserve) FILTER (WHERE sent AND cost IS NOT NULL) AS "Reserved",
                sum(cost) FILTER (WHERE sent AND reserve IS NOT NULL) AS "Settled",
                avg(reserve / nullif(cost,0)) FILTER (WHERE sent AND reserve IS NOT NULL AND cost > 0) AS "ReservationRatio",
                sum(greatest(reserve - cost,0)) FILTER (WHERE sent AND reserve IS NOT NULL AND cost IS NOT NULL) AS "Released",
                count(*) FILTER (WHERE sent AND cost > reserve)::int AS "Overruns",
                sum(cost - reserve) FILTER (WHERE sent AND cost > reserve) AS "OverrunAmount",
                percentile_disc(.5) WITHIN GROUP (ORDER BY reserve - cost)
                    FILTER (WHERE sent AND reserve IS NOT NULL AND cost IS NOT NULL) AS "ErrorP50Usd",
                percentile_disc(.95) WITHIN GROUP (ORDER BY reserve - cost)
                    FILTER (WHERE sent AND reserve IS NOT NULL AND cost IS NOT NULL) AS "ErrorP95Usd",
                count(*) FILTER (WHERE sent AND cached IS NOT NULL AND input_tokens IS NOT NULL)::int AS "CacheSamples",
                count(*) FILTER (WHERE sent AND cached > 0 AND input_tokens IS NOT NULL)::int AS "CacheHits",
                (sum(cached) FILTER (WHERE sent AND input_tokens IS NOT NULL))::bigint AS "CachedInput",
                sum(input_tokens) FILTER (WHERE sent AND cached IS NOT NULL) AS "InputWithCacheDetails",
                sum(savings) AS "CacheSavings", sum(cost) FILTER (WHERE savings IS NOT NULL) AS "CachedOperationCost",
                count(late)::int AS "LateEvidence",
                count(*) FILTER (WHERE competing_evidence OR (late->>'conflict' = 'true' AND NOT corrected))::int AS "ConflictingEvidence"
            FROM attempts GROUP BY GROUPING SETS ((), (operation), (operation, model))
            """).ToArrayAsync(ct);
    }

    public async Task<AiRequestEconomics> AnalyzeRequestsAsync(DateTimeOffset from, DateTimeOffset to, int staleMinutes, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("request_economics");
        if (from < to.AddDays(-92)) from = to.AddDays(-92);
        var stale = DateTimeOffset.UtcNow.AddMinutes(-staleMinutes);
        return await dbContext.Database.SqlQuery<AiRequestEconomics>($"""
            WITH parents AS (
                SELECT "Id", "Status", "DeliveryOutcome", "DurationMs", "CreatedAt" FROM assistant_requests
                WHERE "Intent" <> 'Index' AND "CreatedAt" >= {from} AND "CreatedAt" < {to}
            ), dispatched AS (
                SELECT p."Id", count(*)::int AS attempts, count(a.estimated_cost_usd)::int AS priced,
                    sum(a.estimated_cost_usd) AS cost,
                    sum(a.estimated_cost_usd) FILTER (WHERE a."RepeatReason" = 'VerificationRegeneration' AND a.operation IN ('TutorAgent','ExerciseAgent')) AS regeneration,
                    sum(a.estimated_cost_usd) FILTER (WHERE a.operation = 'VerifierAgent') AS verification
                FROM parents p JOIN ai_usage_records a ON a.request_id = p."Id"::text AND a."DispatchedAt" IS NOT NULL GROUP BY p."Id"
            ), cohort AS (
                SELECT p.*, d.attempts, d.priced, d.cost, d.regeneration, d.verification, p."Status" <> 'Started' AS completed, p."DeliveryOutcome" = 'ResponseCompleted' AS delivered,
                    p."Status" = 'Started' AND p."CreatedAt" <= {stale} AS abandoned,
                    p."DeliveryOutcome" = 'NotSent' AS not_sent
                FROM parents p JOIN dispatched d ON p."Id" = d."Id"
            )
            SELECT count(*)::int AS "Admitted", count(*) FILTER (WHERE completed)::int AS "Completed",
                count(*) FILTER (WHERE delivered)::int AS "Delivered", count(*) FILTER (WHERE not_sent)::int AS "NotSent",
                count(*) FILTER (WHERE abandoned)::int AS "Abandoned",
                count(*) FILTER (WHERE completed AND delivered IS NOT TRUE AND not_sent IS NOT TRUE)::int AS "DeliveryUnknown",
                coalesce(sum(priced), 0)::int AS "PricedAttempts", coalesce(sum(attempts), 0)::int AS "DispatchedAttempts",
                sum(cost) AS "WorkloadCost", sum(cost) FILTER (WHERE completed) AS "CompletedCost",
                sum(cost) FILTER (WHERE delivered) AS "DeliveredCost", sum(cost) FILTER (WHERE completed AND "Status" <> 'Succeeded') AS "FailedCost",
                sum(cost) FILTER (WHERE abandoned) AS "AbandonedCost", sum(cost) FILTER (WHERE not_sent) AS "NotSentCost",
                sum(regeneration) AS "RegenerationCost", sum(verification) AS "VerificationCost",
                count(*) FILTER (WHERE completed AND "DurationMs" > 0)::int AS "LatencySamples",
                percentile_cont(.5) WITHIN GROUP (ORDER BY "DurationMs"::double precision) FILTER (WHERE completed AND "DurationMs" > 0) AS "P50Ms",
                percentile_cont(.95) WITHIN GROUP (ORDER BY "DurationMs"::double precision) FILTER (WHERE completed AND "DurationMs" > 0) AS "P95Ms",
                percentile_cont(.99) WITHIN GROUP (ORDER BY "DurationMs"::double precision) FILTER (WHERE completed AND "DurationMs" > 0) AS "P99Ms"
            FROM cohort
            """).SingleAsync(ct);
    }
}
