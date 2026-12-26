namespace MathArchive.Application.Ai;

public sealed class AiObservationOptions
{
    public int MinimumSamples { get; set; } = 20;
    public decimal FailurePercent { get; set; } = 20;
    public decimal RepeatPercent { get; set; } = 25;
    public decimal OverrunPercent { get; set; } = 15;
    public decimal SpendingIncreasePercent { get; set; } = 100;
    public decimal MinimumSpendingBaselineUsd { get; set; } = .01m;
    public int LockP95Milliseconds { get; set; } = 100;
}

public sealed record AiOperationAnalysis(string? Operation, string? Model, int Attempts, int Dispatched,
    int Succeeded, int Failed, int Cancelled, int TimedOut, int Unresolved, int MissingUsage, int Unpriced, int Priced,
    int PricedDispatched, decimal? Cost, decimal? DispatchedCost, decimal? FailedCost, decimal? CancelledCost, decimal? RepeatedCost,
    long? Input, long? Output, int Repeats, int LatencySamples, double? P50Ms, double? P95Ms, double? P99Ms,
    int ComparableReservations, decimal? Reserved, decimal? Settled, decimal? ReservationRatio, decimal? Released,
    int Overruns, decimal? OverrunAmount, decimal? ErrorP50Usd, decimal? ErrorP95Usd,
    int CacheSamples, int CacheHits, long? CachedInput, long? InputWithCacheDetails,
    decimal? CacheSavings, decimal? CachedOperationCost, int LateEvidence, int ConflictingEvidence)
{
    public decimal? AveragePricedDispatchUsd => PricedDispatched == 0 ? null : DispatchedCost / PricedDispatched;
    public decimal? DispatchCoverage => Dispatched == 0 ? null : (decimal)PricedDispatched / Dispatched;
    public decimal? ReportedCachedRatio => InputWithCacheDetails is > 0 ? (decimal?)CachedInput / InputWithCacheDetails : null;
    public decimal? CacheCounterfactualUsd => CacheSavings + CachedOperationCost;
}

public sealed record AiRequestEconomics(int Admitted, int Completed, int Delivered, int NotSent, int Abandoned, int DeliveryUnknown,
    int PricedAttempts, int DispatchedAttempts, decimal? WorkloadCost, decimal? CompletedCost, decimal? DeliveredCost,
    decimal? FailedCost, decimal? AbandonedCost, decimal? NotSentCost, decimal? RegenerationCost,
    decimal? VerificationCost, int LatencySamples, double? P50Ms, double? P95Ms, double? P99Ms)
{
    public decimal? AverageCompletedUsd => Completed == 0 ? null : CompletedCost / Completed;
    public decimal? AverageDeliveredUsd => Delivered == 0 ? null : DeliveredCost / Delivered;
    public decimal? WorkloadPerDeliveredUsd => Delivered == 0 ? null : WorkloadCost / Delivered;
}

public sealed record AiIndexReuse(int IndexRuns, int? ReusedEmbeddings, int? ReusedExtraction,
    int NewEmbeddingAttempts, int OcrAttempts, decimal? Cost, decimal? RetryCost);
public sealed record AiOperationalAnalysis(DateTimeOffset From, DateTimeOffset To, bool RangeLimited,
    AiOperationAnalysis Totals, IReadOnlyList<AiOperationAnalysis> Operations, IReadOnlyList<AiOperationAnalysis> Models,
    IReadOnlyList<string> Warnings, IReadOnlyList<AiLatencySample> RuntimeLatency, AiIndexReuse? IndexReuse)
{
    public DateTimeOffset RuntimeSampledAt { get; init; }
    public DateTimeOffset? BudgetGaugeSampledAt { get; init; }
    public bool BudgetGaugeStale { get; init; }
}

public interface IAiObservabilityRepository
{
    Task<AiOperationalAnalysis> AnalyzeAsync(AiUsageQuery query, AiObservationOptions options, CancellationToken ct);
    Task<AiRequestEconomics> AnalyzeRequestsAsync(DateTimeOffset from, DateTimeOffset to, int staleMinutes, CancellationToken ct);
}

public static class AiAnomalies
{
    public static string[] Evaluate(AiOperationAnalysis current, AiOperationAnalysis prior, AiObservationOptions options, AiLatencySample? budgetLock)
    {
        var minimum = Math.Max(2, options.MinimumSamples);
        var warnings = new List<string>();
        if (current.Dispatched >= minimum)
        {
            if ((current.Failed + current.TimedOut) * 100m / current.Dispatched >= options.FailurePercent) warnings.Add("Failures");
            if (current.Repeats * 100m / current.Dispatched >= options.RepeatPercent) warnings.Add("Repeats");
        }
        if (current.ComparableReservations >= minimum &&
            current.Overruns * 100m / current.ComparableReservations >= options.OverrunPercent) warnings.Add("Overruns");
        if (current.Priced >= minimum && prior.Priced >= minimum && prior.Cost is > 0 && prior.Cost >= options.MinimumSpendingBaselineUsd &&
            current.Cost is decimal cost && (cost - prior.Cost.Value) * 100m / prior.Cost.Value >= options.SpendingIncreasePercent)
            warnings.Add("SpendingIncrease");
        if (current.Unresolved > prior.Unresolved && current.Unresolved >= minimum) warnings.Add("UnresolvedIncrease");
        if (budgetLock is not null && budgetLock.Count >= minimum && budgetLock.P95Ms >= options.LockP95Milliseconds)
            warnings.Add("LockLatency");
        if (current.Unpriced > 0) warnings.Add("Unpriced");
        if (current.MissingUsage > 0) warnings.Add("MissingUsage");
        if (current.ConflictingEvidence > 0) warnings.Add("ConflictingEvidence");
        return warnings.ToArray();
    }
}
