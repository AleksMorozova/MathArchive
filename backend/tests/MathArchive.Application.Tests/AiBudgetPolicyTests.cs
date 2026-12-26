using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using Microsoft.Extensions.Configuration;

namespace MathArchive.Application.Tests;

public sealed class AiBudgetPolicyTests
{
    [Fact]
    public void Resolves_global_and_own_scope_but_excludes_disabled_and_other_scopes()
    {
        var settings = new AiBudgetSettings { Policies = [
            new(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, 10),
            new(AiBudgetScope.Assistant, AiBudgetPeriod.Daily, AiBudgetMode.Hard, 0),
            new(AiBudgetScope.Assistant, AiBudgetPeriod.Monthly, AiBudgetMode.Disabled, 0),
            new(AiBudgetScope.Poster, AiBudgetPeriod.Daily, AiBudgetMode.Soft, 1)
        ] };
        Assert.True(settings.IsValid());
        Assert.Equal(2, settings.Applicable(AiBudgetScope.Assistant).Count());
        Assert.Equal(2, settings.Applicable(AiBudgetScope.Poster).Count());
        Assert.Single(settings.Applicable(AiBudgetScope.Indexing));
        settings.Policies = [.. settings.Policies, settings.Policies[0]];
        Assert.False(settings.IsValid());
    }

    [Fact]
    public void Displays_threshold_and_capacity_without_double_counting_adjustments()
    {
        var totals = new AiBudgetTotals(1m, 0.4m, 0.5m, 0.1m, -0.5m, 0, 2, 3);
        var day = new DateOnly(2026, 1, 1);
        var settings = new AiBudgetSettings { WarningThresholds = [50, 75, 90, 100], OutstandingWarningPercent = 25 };
        var policy = new AiBudgetPolicy(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Soft, 2.5m);
        var view = AiBudgetView.Create(policy, day, day.AddMonths(1), totals, settings);
        Assert.Equal(2m, totals.CommittedUsd);
        Assert.Equal(0.5m, view.AvailableUsd);
        Assert.Equal(75, view.WarningPercent);
        Assert.True(view.OutstandingWarning);
        Assert.False(view.Exhausted);
        Assert.True(AiBudgetView.Create(policy with { Mode = AiBudgetMode.Hard, LimitUsd = 0 }, day, day, totals, settings).Exhausted);
        Assert.Null(AiBudgetView.Create(policy with { Mode = AiBudgetMode.Disabled }, day, day, totals, settings).AvailableUsd);
    }

    [Fact]
    public void Startup_configuration_binds_typed_scope_period_and_mode()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Assistant:Spending:Policies:0:Scope"] = "Global",
            ["Assistant:Spending:Policies:0:Period"] = "Monthly",
            ["Assistant:Spending:Policies:0:Mode"] = "Hard",
            ["Assistant:Spending:Policies:0:LimitUsd"] = "1.25"
        }).Build();
        var options = config.GetSection("Assistant").Get<AssistantOptions>()!;
        Assert.True(options.IsValid());
        Assert.Equal(new AiBudgetPolicy(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, 1.25m),
            Assert.Single(options.Spending.Policies));
    }

    [Fact]
    public void Converts_offsets_to_utc_and_requires_evidence_for_charge_assertions()
    {
        var day = AiBudgetSettings.UtcDay(new DateTimeOffset(2026, 2, 1, 0, 30, 0, TimeSpan.FromHours(2)));
        Assert.Equal(new DateOnly(2026, 1, 31), day);
        Assert.Equal(new DateOnly(2026, 1, 1), AiBudgetSettings.Month(day));
        Assert.False(new AiBudgetResolutionInput(AiBudgetResolutionAction.VerifiedNoCharge, "Checked", null).IsValid());
        Assert.False(new AiBudgetResolutionInput(AiBudgetResolutionAction.VerifiedUsage, "Checked", "Report").IsValid());
        Assert.True(new AiBudgetResolutionInput(AiBudgetResolutionAction.AcceptUncertainty, "Still investigating", null).IsValid());
    }
}
