using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace MathArchive.Application.Ai;

public sealed record AiLatencySample(string Stage, long Count, double? P50Ms, double? P95Ms, double? P99Ms,
    DateTimeOffset? LastObservedAt = null);

public static class AiTelemetry
{
    public const string Name = "MathArchive.AI";
    private static readonly ActivitySource Traces = new(Name);
    private static readonly Meter Meter = new(Name);
    private static readonly Histogram<double> Durations = Meter.CreateHistogram<double>("matharchive.ai.duration", "ms");
    private static readonly Counter<long> Events = Meter.CreateCounter<long>("matharchive.ai.events");
    private static readonly double[] Boundaries = [1, 2, 5, 10, 20, 50, 100, 125, 150, 175, 200, 250, 300, 400, 500,
        1000, 2000, 5000, 10000, 30000, 60000, 120000, 600000];
    private static readonly ConcurrentDictionary<string, Buckets> Timings = new();
    private sealed record BudgetSample(AiBudgetView[] Views, DateTimeOffset? SampledAt);
    private static BudgetSample budgets = new([], null);

    static AiTelemetry()
    {
        Meter.CreateObservableGauge("matharchive.ai.budget.outstanding", () =>
            Volatile.Read(ref budgets).Views.Select(v => new System.Diagnostics.Metrics.Measurement<decimal>(
                v.Totals.ActiveUsd + v.Totals.UnresolvedUsd + v.Totals.UnattributedUsd,
                new("scope", v.Policy.Scope.ToString()), new("period", v.Policy.Period.ToString()))), "USD");
        Meter.CreateObservableGauge("matharchive.ai.budget.threshold", () =>
            Volatile.Read(ref budgets).Views.Select(v => new System.Diagnostics.Metrics.Measurement<int>(v.WarningPercent ?? 0,
                new("scope", v.Policy.Scope.ToString()), new("period", v.Policy.Period.ToString()))), "%");
        Meter.CreateObservableGauge("matharchive.ai.budget.sample_age", () =>
            BudgetSampledAt is { } at ? new System.Diagnostics.Metrics.Measurement<double>[] {
                new(Math.Max(0, (DateTimeOffset.UtcNow - at).TotalSeconds)) } : [], "s");
    }

    public static DateTimeOffset? BudgetSampledAt => Volatile.Read(ref budgets).SampledAt;
    public static readonly TimeSpan BudgetSampleFreshness = TimeSpan.FromMinutes(2);
    public static bool IsBudgetSampleStale(DateTimeOffset? sampledAt, DateTimeOffset now) =>
        sampledAt is null || now - sampledAt > BudgetSampleFreshness;

    public static void ObserveBudgets(IEnumerable<AiBudgetView> views, DateTimeOffset sampledAt) =>
        Volatile.Write(ref budgets, new(views.Where(v => v.Policy.Mode != AiBudgetMode.Disabled).ToArray(), sampledAt));

    public static Measurement Measure(string stage, string? operation = null, Guid? correlation = null) =>
        new(stage, operation, correlation);

    public static void Event(string outcome, string? operation = null, AiBudgetScope? scope = null)
    {
        Events.Add(1, new("outcome", outcome), new("operation", KnownOperation(operation)), new("scope", scope?.ToString() ?? "None"));
    }

    public static AiLatencySample[] Snapshot() =>
        Timings.Select(x => x.Value.Snapshot(x.Key)).OrderBy(x => x.Stage, StringComparer.Ordinal).ToArray();

    private static string KnownOperation(string? value) => value is
        "RouterAgent" or "TutorAgent" or "ExerciseAgent" or "VerifierAgent" or "Embedding" or
        "IndexEmbedding" or "IndexVision" or "MaterialAnalysis" or "ImagePosterTransformation" ? value : "Other";

    public sealed class Measurement : IDisposable
    {
        private readonly string stage;
        private readonly string operation;
        private readonly Activity? span;
        private readonly long start = Stopwatch.GetTimestamp();

        internal Measurement(string stage, string? operation, Guid? correlation)
        {
            this.stage = stage;
            this.operation = KnownOperation(operation);
            span = Traces.StartActivity("ai." + stage);
            span?.SetTag("ai.operation", this.operation);
            if (correlation.HasValue) span?.SetTag("ai.correlation_id", correlation.Value);
        }

        public long ElapsedMilliseconds => (long)Stopwatch.GetElapsedTime(start).TotalMilliseconds;

        public void Dispose()
        {
            var ms = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            Durations.Record(ms, new("stage", stage), new("operation", operation));
            Timings.GetOrAdd(stage, static _ => new()).Record(ms);
            span?.Dispose();
        }
    }

    // Bounded process-lifetime window for local admin inspection. External readers use Meter directly.
    private sealed class Buckets
    {
        private readonly long[] counts = new long[Boundaries.Length + 1];
        private long lastObservedAt;
        public void Record(double ms)
        {
            var index = Array.FindIndex(Boundaries, bound => ms <= bound);
            Interlocked.Increment(ref counts[index < 0 ? Boundaries.Length : index]);
            Interlocked.Exchange(ref lastObservedAt, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }

        public AiLatencySample Snapshot(string stage)
        {
            var values = counts.Select((_, i) => Interlocked.Read(ref counts[i])).ToArray();
            var count = values.Sum();
            double? Percentile(double fraction, int minimum)
            {
                if (count < minimum) return null;
                var rank = Math.Ceiling(count * fraction);
                long seen = 0;
                for (var i = 0; i < Boundaries.Length; i++)
                {
                    seen += values[i];
                    if (seen >= rank) return Boundaries[i];
                }
                return null;
            }
            var last = Interlocked.Read(ref lastObservedAt);
            return new(stage, count, Percentile(.5, 5), Percentile(.95, 20), Percentile(.99, 100),
                last == 0 ? null : DateTimeOffset.FromUnixTimeMilliseconds(last));
        }
    }
}
