using System.Net;
using System.Net.Http.Json;
using MathArchive.Application;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class AiBudgetIntegrationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Concurrent_scopes_share_global_capacity_and_rejections_leave_no_partial_reservation()
    {
        using var first = Services();
        using var second = Services();
        var settings = new AssistantOptions { Spending = new() { Policies = [
            new(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, 0.10m),
            new(AiBudgetScope.Assistant, AiBudgetPeriod.Daily, AiBudgetMode.Hard, 0.04m),
            new(AiBudgetScope.Poster, AiBudgetPeriod.Daily, AiBudgetMode.Soft, 0m)
        ] } };
        var store = first.GetRequiredService<IAssistantStore>();
        await store.SaveSettingsAsync(settings, default);
        var now = DateTimeOffset.UtcNow;
        var attempts = Enumerable.Range(0, 30).Select(i => Row(i % 2 == 0 ? "TutorAgent" : "ImagePosterTransformation", now, 0.01m)).ToArray();
        var admissions = await Task.WhenAll(attempts.Select((row, i) => (i % 2 == 0 ? first : second)
            .GetRequiredService<IAiAttemptRepository>().PrepareAsync(row, i % 2 == 0 ? 1m : null, default)));
        Assert.Equal(10, admissions.Count(x => x));
        await using var db = Db();
        var saved = await db.AiUsageRecords.ToArrayAsync();
        Assert.Equal(10, saved.Length);
        Assert.InRange(saved.Count(x => x.BudgetScope == "Assistant"), 0, 4);
        Assert.Contains(saved, x => x.BudgetScope == "Poster");
        Assert.Equal(saved.Count(x => x.BudgetScope == "Assistant") * 0.01m,
            await store.DailySpendAsync(AiBudgetSettings.UtcDay(now), default));

        var budgets = await first.GetRequiredService<IAiBudgetRepository>()
            .BudgetViewsAsync(AiBudgetSettings.UtcDay(now), settings.Spending, now, default);
        var global = budgets.Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Monthly);
        Assert.Equal(0.10m, global.Totals.ActiveUsd);
        Assert.Equal(0m, global.AvailableUsd);
        Assert.True(global.Exhausted);
        Assert.True(budgets.Single(x => x.Policy.Scope == AiBudgetScope.Poster && x.Policy.Period == AiBudgetPeriod.Daily).LimitReached);
    }

    [Fact]
    public async Task Settlement_once_uses_original_day_and_month_after_policy_edit_and_records_overrun()
    {
        using var first = Services();
        using var second = Services();
        var store = first.GetRequiredService<IAssistantStore>();
        var attempts = first.GetRequiredService<IAiAttemptRepository>();
        var january = new DateTimeOffset(2026, 1, 31, 23, 59, 59, TimeSpan.Zero);
        var february = january.AddMinutes(1);
        var row = Row("IndexEmbedding", january, 0.04m);
        Assert.True(await attempts.PrepareAsync(row, 1m, default));
        Assert.True(await attempts.MarkDispatchedAsync(row.Id, january, default));
        var settings = new AiBudgetSettings { Policies = [new(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, 0.07m)] };
        await store.SaveSettingsAsync(new AssistantOptions { Spending = settings }, default);
        var completion = new AiAttemptCompletion(AiRequestStatus.Succeeded, february, 500, new(100, 0), 0.08m, null);
        var results = await Task.WhenAll(attempts.FinalizeAsync(row.Id, completion, default),
            second.GetRequiredService<IAiAttemptRepository>().FinalizeAsync(row.Id, completion, default));
        Assert.Single(results, value => value);
        Assert.Equal(0.08m, await store.DailySpendAsync(new(2026, 1, 31), default));
        Assert.Equal(0, await store.DailySpendAsync(new(2026, 2, 1), default));
        var repo = first.GetRequiredService<IAiBudgetRepository>();
        var old = (await repo.BudgetViewsAsync(new(2026, 1, 31), settings, february, default))
            .Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Monthly);
        var current = (await repo.BudgetViewsAsync(new(2026, 2, 1), settings, february, default))
            .Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Monthly);
        Assert.Equal(0.08m, old.Totals.CalculatedUsd);
        Assert.Equal(1, old.Totals.Overruns);
        Assert.Equal(0, old.Totals.UnattributedUsd);
        Assert.Equal(0, current.Totals.CommittedUsd);
        Assert.False(await attempts.PrepareAsync(Row("MaterialAnalysis", january, 0.001m), null, default));
        Assert.True(await attempts.PrepareAsync(Row("MaterialAnalysis", february, 0.001m), null, default));
    }

    [Fact]
    public async Task Dispatch_races_cancellation_and_verified_release_applies_only_once()
    {
        using var first = Services();
        using var second = Services();
        var store = first.GetRequiredService<IAssistantStore>();
        var budgets = first.GetRequiredService<IAiBudgetRepository>();
        var attempts = first.GetRequiredService<IAiAttemptRepository>();
        var when = DateTimeOffset.UtcNow.AddHours(-1);
        var now = DateTimeOffset.UtcNow;
        var settings = new AiBudgetSettings();
        var handoff = Row("TutorAgent", when, 0.03m);
        Assert.True(await attempts.PrepareAsync(handoff, 1m, default));
        var cancellation = new AiBudgetResolutionInput(AiBudgetResolutionAction.CancelUndispatched, "Dispatch was not committed", null);
        var race = await Task.WhenAll(attempts.MarkDispatchedAsync(handoff.Id, when, default),
            second.GetRequiredService<IAiBudgetRepository>().ResolveAsync(handoff.Id, cancellation, "owner", now, settings, default));
        Assert.Single(race, value => value);
        Assert.Equal(race[0] ? 0.03m : 0, await store.DailySpendAsync(AiBudgetSettings.UtcDay(when), default));

        var shipped = Row("IndexVision", when, 0.02m);
        Assert.True(await attempts.PrepareAsync(shipped, 1m, default));
        Assert.True(await attempts.MarkDispatchedAsync(shipped.Id, when, default));
        Assert.False(await budgets.ResolveAsync(shipped.Id, cancellation, "owner", now, settings, default));
        Assert.Contains(await budgets.CommitmentsAsync(1, false, default), x => x.Id == shipped.Id);
        var evidence = new AiBudgetResolutionInput(AiBudgetResolutionAction.VerifiedNoCharge, "Verified absence of charge", "report-01");
        var release = await Task.WhenAll(budgets.ResolveAsync(shipped.Id, evidence, "owner", now, settings, default),
            second.GetRequiredService<IAiBudgetRepository>().ResolveAsync(shipped.Id, evidence, "owner", now, settings, default));
        Assert.Single(release, value => value);
        Assert.Equal(race[0] ? 0.03m : 0, await store.DailySpendAsync(AiBudgetSettings.UtcDay(when), default));
        Assert.False(await attempts.FinalizeAsync(shipped.Id,
            new(AiRequestStatus.Succeeded, now, 5, new(10, 10), 0.01m, null), default));
        var audited = Assert.Single(await budgets.CommitmentsAsync(1, true, default), x => x.Id == shipped.Id);
        Assert.Contains("report-01", audited.ResolutionJson);
        Assert.Contains("owner", audited.ResolutionJson);
        var usage = first.GetRequiredService<IAiUsageRepository>();
        var query = new AiUsageQuery(null, null, null, null, null, RequestId: shipped.RequestId);
        var history = Assert.Single((await usage.GetHistoryAsync(query, default)).Items);
        Assert.False(history.Unresolved);
        Assert.Equal("VerifiedNoCharge", history.BudgetResolutionAction);
        var accounting = (await usage.GetSummaryAsync(query, default)).Accounting!;
        Assert.Equal(0, accounting.Unresolved);
        Assert.Equal(0m, accounting.HeldReservationUsd);
    }

    [Fact]
    public async Task Admin_resolution_keeps_audit_separate_and_protects_settings_from_anonymous_changes()
    {
        using var services = Services();
        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var when = DateTimeOffset.UtcNow.AddHours(-1);
        var row = Row("TutorAgent", when, 0.03m);
        Assert.True(await attempts.PrepareAsync(row, 1m, default));
        Assert.True(await attempts.MarkDispatchedAsync(row.Id, when, default));
        var resolution = new AiBudgetResolutionInput(AiBudgetResolutionAction.AcceptUncertainty, "No usable invoice evidence", null);
        using var guest = fixture.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.PutAsJsonAsync("/api/admin/assistant/settings", new AssistantOptions())).StatusCode);
        var path = $"/api/admin/assistant/budgets/commitments/{row.Id}/resolve";
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.PostAsJsonAsync(path, resolution, fixture.JsonOptions)).StatusCode);
        using var admin = await fixture.CreateAuthorizedClientAsync();
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PostAsJsonAsync(path, resolution, fixture.JsonOptions)).StatusCode);
        var overview = await admin.GetAsync("/api/admin/assistant/budgets");
        Assert.Equal(HttpStatusCode.OK, overview.StatusCode);
        await using var db = Db();
        var saved = await db.AiUsageRecords.SingleAsync(x => x.Id == row.Id);
        Assert.Null(saved.EstimatedCostUsd);
        Assert.Null(saved.InputTokens);
        Assert.Null(saved.PricingQuoteJson);
        Assert.Equal(0, saved.BudgetAdjustmentUsd);
        Assert.Contains("No usable invoice evidence", saved.BudgetResolutionJson);
        var budget = (await services.GetRequiredService<IAiBudgetRepository>().BudgetViewsAsync(
            AiBudgetSettings.UtcDay(when), new(), DateTimeOffset.UtcNow, default))
            .Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Daily);
        Assert.Equal(0.03m, budget.Totals.UnresolvedUsd);
    }

    [Fact]
    public async Task Verified_usage_changes_only_the_budget_and_uses_the_frozen_dispatch_tariff()
    {
        using var services = Services();
        var time = DateTimeOffset.UtcNow.AddHours(-1);
        var calculator = new OpenAiUsageCostCalculator(Microsoft.Extensions.Options.Options.Create(new OpenAiOptions
        {
            Pricing = new() { ["test"] = new() { InputPerMillionTokensUsd = 0.15m, OutputPerMillionTokensUsd = 0.60m } }
        }));
        var accounting = new AiAttemptAccounting(services.GetRequiredService<IAiAttemptRepository>(), calculator, new FixedClock(time),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<AiAttemptAccounting>.Instance);
        var quote = accounting.Quote("TutorAgent", "test", 1000, 500);
        var row = (await accounting.StartAsync("TutorAgent", "test", null, null, null, 1, quote, 1m, default))!;
        await using var db = Db();
        var original = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == row.Id);
        var budgets = services.GetRequiredService<IAiBudgetRepository>();
        var input = new AiBudgetResolutionInput(AiBudgetResolutionAction.VerifiedUsage, "Compared with provider report", "report-02",
            new(100, 50, Details: new(CachedInput: 0)));
        Assert.True(await budgets.ResolveAsync(row.Id, input, "owner", DateTimeOffset.UtcNow, new(), default));
        var resolved = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == row.Id);
        Assert.Equal(original.PricingQuoteJson, resolved.PricingQuoteJson);
        Assert.Null(resolved.PricingResultJson);
        Assert.Null(resolved.InputTokens);
        Assert.Null(resolved.EstimatedCostUsd);
        Assert.Equal(-0.000405m, resolved.BudgetAdjustmentUsd);
        var views = await budgets.BudgetViewsAsync(AiBudgetSettings.UtcDay(time), new(), DateTimeOffset.UtcNow, default);
        var global = views.Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Daily);
        Assert.Equal(0.000045m, global.Totals.VerifiedAdjustmentUsd);
        Assert.Equal(0.000045m, global.Totals.CommittedUsd);
        Assert.Equal(0, global.Totals.CalculatedUsd);
    }

    [Fact]
    public async Task Unpriced_admin_dispatch_fails_closed_only_with_an_applicable_hard_policy()
    {
        using var services = Services();
        var store = services.GetRequiredService<IAssistantStore>();
        var settings = new AssistantOptions { Spending = new() { Policies = [
            new(AiBudgetScope.Poster, AiBudgetPeriod.Daily, AiBudgetMode.Hard, 1)
        ] } };
        await store.SaveSettingsAsync(settings, default);
        var accounting = services.GetRequiredService<AiAttemptAccounting>();
        await Assert.ThrowsAsync<AiLimitExceededException>(() =>
            accounting.StartAsync("ImagePosterTransformation", "unpriced", null, "owner", null, 1, null, null, default));
        await using var db = Db();
        Assert.False(await db.AiUsageRecords.AnyAsync());
        settings.Spending.Policies = [new(AiBudgetScope.Poster, AiBudgetPeriod.Daily, AiBudgetMode.Hard, 0)];
        await store.SaveSettingsAsync(settings, default);
        Assert.False(await services.GetRequiredService<IAiAttemptRepository>().PrepareAsync(
            Row("ImagePosterTransformation", DateTimeOffset.UtcNow, 0.01m), null, default));
        Assert.False(await db.AiUsageRecords.AnyAsync());
        settings.Spending.Policies = [new(AiBudgetScope.Poster, AiBudgetPeriod.Daily, AiBudgetMode.Soft, 0)];
        await store.SaveSettingsAsync(settings, default);
        var allowed = await accounting.StartAsync("ImagePosterTransformation", "unpriced", null, "owner",
            null, 1, null, null, default);
        Assert.NotNull(allowed);
        Assert.Equal(AiRequestStatus.Dispatched, (await db.AiUsageRecords.SingleAsync()).Status);
    }

    private sealed class FixedClock(DateTimeOffset now) : MathArchive.Application.Common.IClock
    {
        public DateTimeOffset UtcNow => now;
    }

    [Fact]
    public async Task Upgrade_preserves_old_unattributed_commitments_and_known_cost()
    {
        await using var db = Db();
        var migrator = db.GetService<IMigrator>();
        var day = new DateOnly(2026, 5, 8);
        var at = new DateTimeOffset(day.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var id = Guid.NewGuid();
        try
        {
            await migrator.MigrateAsync("20261225130000_AddAiTariffSnapshots");
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO ai_daily_spend ("Day", "CommittedUsd") VALUES ({day}, 0.1);
                INSERT INTO ai_usage_records (id, started_at, operation, model, status, duration_ms, estimated_cost_usd,
                    "Provider", "ReservationUsd", "ReservationDay", "CompletedAt")
                VALUES ({id}, {at}, 'TutorAgent', 'test', 'Succeeded', 5, 0.03, 'OpenAI', 0.04, {day}, {at});
                """);
        }
        finally { await migrator.MigrateAsync(); }

        Assert.False(db.Database.HasPendingModelChanges());
        var stored = await db.AiUsageRecords.SingleAsync(x => x.Id == id);
        Assert.Null(stored.BudgetScope);
        Assert.Null(stored.BudgetResolutionJson);
        using var services = Services();
        var repo = services.GetRequiredService<IAiBudgetRepository>();
        var global = (await repo.BudgetViewsAsync(day, new(), at, default))
            .Single(x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Daily);
        Assert.Equal(0.03m, global.Totals.CalculatedUsd);
        Assert.Equal(0.07m, global.Totals.UnattributedUsd);
        Assert.Equal(0.1m, global.Totals.CommittedUsd);
    }

    private ServiceProvider Services()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:DefaultConnection"] = fixture.ConnectionString
        }).Build();
        return new ServiceCollection().AddLogging().AddApplication().AddInfrastructure(config, runHostedServices: false)
            .BuildServiceProvider();
    }

    private MathArchiveDbContext Db() => new(new DbContextOptionsBuilder<MathArchiveDbContext>()
        .UseNpgsql(fixture.ConnectionString).Options);

    private static AiUsageRecord Row(string operation, DateTimeOffset at, decimal reservation)
    {
        var row = new AiUsageRecord(at, operation, "test", AiRequestStatus.Prepared, 0,
            null, null, null, null, Guid.NewGuid().ToString(), null, null, null);
        row.PrepareOpenAi(null, 1, reservation, null, null);
        row.AllocateBudget(AiBudgetSettings.ScopeFor(operation).ToString());
        return row;
    }
}
