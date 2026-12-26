using MathArchive.Application.Ai;

namespace MathArchive.Application.Tests;

public sealed class AiObservabilityTests
{
    [Fact]
    public void Request_denominators_keep_cost_of_delivered_and_workload_separate()
    {
        var data = new AiRequestEconomics(4, 3, 1, 2, 1, 0, 4, 5, .40m, .30m, .10m,
            .20m, .10m, .20m, .02m, .04m, 3, 150, 190, 198);
        Assert.Equal(.10m, data.AverageCompletedUsd);
        Assert.Equal(.10m, data.AverageDeliveredUsd);
        Assert.Equal(.40m, data.WorkloadPerDeliveredUsd);
        Assert.Null((data with { Delivered = 0 }).WorkloadPerDeliveredUsd);
        Assert.Null((data with { CompletedCost = null }).AverageCompletedUsd);
    }

    [Fact]
    public void Histogram_uses_samples_instead_of_averaging_quantiles()
    {
        using (AiTelemetry.Measure("test_histogram")) { }
        using (AiTelemetry.Measure("test_histogram")) { }
        var sample = Assert.Single(AiTelemetry.Snapshot(), x => x.Stage == "test_histogram");
        Assert.Equal(2, sample.Count);
        Assert.NotNull(sample.LastObservedAt);
        Assert.Null(sample.P50Ms);
        Assert.Null(sample.P95Ms);
        Assert.Null(sample.P99Ms);
        for (var i = 0; i < 18; i++) using (AiTelemetry.Measure("test_histogram")) { }
        var enoughForP95 = Assert.Single(AiTelemetry.Snapshot(), x => x.Stage == "test_histogram");
        Assert.NotNull(enoughForP95.P95Ms);
        Assert.Null(enoughForP95.P99Ms);
    }

    [Fact]
    public void Missing_and_expired_budget_samples_are_stale()
    {
        var sampled = new DateTimeOffset(2026, 7, 15, 12, 0, 0, TimeSpan.Zero);
        Assert.True(AiTelemetry.IsBudgetSampleStale(null, sampled));
        Assert.False(AiTelemetry.IsBudgetSampleStale(sampled, sampled.AddMinutes(1)));
        Assert.True(AiTelemetry.IsBudgetSampleStale(sampled, sampled.AddMinutes(3)));
    }
}
