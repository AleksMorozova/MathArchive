using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using MathArchive.Application;
using MathArchive.Application.Ai;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class AiObservabilityIntegrationTests(ApiIntegrationFixture fixture, ITestOutputHelper output) : IAsyncLifetime
{
    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Public_response_records_server_completion_without_inventing_a_paid_attempt()
    {
        using var services = Services();
        var store = services.GetRequiredService<MathArchive.Application.Assistant.IAssistantStore>();
        await store.SaveSettingsAsync(new() { Enabled = true, RagEnabled = false }, default);
        using var client = fixture.CreateClient();
        using var response = await client.PostAsJsonAsync("/api/assistant/query", new { question = "Знайди матеріали" });
        response.EnsureSuccessStatusCode();
        var answer = await response.Content.ReadFromJsonAsync<MathArchive.Application.Assistant.AssistantResult>(fixture.JsonOptions);
        Assert.NotNull(answer);
        for (var check = 0; check < 20; check++)
        {
            if ((await store.RequestAsync(answer.RequestId, default))?.DeliveryOutcome == "ResponseCompleted") break;
            await Task.Delay(20);
        }
        var audit = await store.RequestAsync(answer.RequestId, default);
        Assert.Equal("ResponseCompleted", audit!.DeliveryOutcome);
        await using var db = Db();
        Assert.False(await db.AiUsageRecords.AnyAsync());
    }

    [Fact]
    public async Task Canonical_aggregates_include_failed_known_cost_and_keep_delivery_and_regeneration_separate()
    {
        using var services = Services();
        var repository = services.GetRequiredService<IAiObservabilityRepository>();
        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var time = DateTimeOffset.UtcNow.AddHours(-2);
        var delivered = new AssistantRequest { Query = "Synthetic", Status = "Succeeded", DeliveryOutcome = "ResponseCompleted", DurationMs = 180, CreatedAt = time };
        var failed = new AssistantRequest { Query = "Synthetic", Status = "Failed", DeliveryOutcome = "NotSent", DurationMs = 200, CreatedAt = time };
        var abandoned = new AssistantRequest { Query = "Synthetic", CreatedAt = time };
        await using var db = Db();
        db.AddRange(delivered, failed, abandoned);
        await db.SaveChangesAsync();

        var tutor = Row("TutorAgent", time, delivered.Id, .003m);
        var verify = Row("VerifierAgent", time.AddSeconds(1), delivered.Id, .002m);
        var retry = Row("TutorAgent", time.AddSeconds(2), delivered.Id, .002m);
        retry.DescribeRepeat("VerificationRegeneration");
        var broken = Row("TutorAgent", time, failed.Id, .001m);
        var outstanding = Row("ExerciseAgent", time, abandoned.Id, .003m);
        foreach (var row in new[] { tutor, verify, retry, broken, outstanding })
        {
            Assert.True(await attempts.PrepareAsync(row, 1m, default));
            Assert.True(await attempts.MarkDispatchedAsync(row.Id, row.StartedAt, default));
        }

        var price = """{"observed":{"details":{"cachedInput":40}},"result":{"cacheSavingsUsd":0.0001}}""";
        Assert.True(await attempts.FinalizeAsync(tutor.Id, Completed(.002m, 80, price), default));
        Assert.True(await attempts.FinalizeAsync(verify.Id, Completed(.001m, 100), default));
        Assert.True(await attempts.FinalizeAsync(retry.Id, Completed(.001m, 120), default));
        Assert.True(await attempts.FinalizeAsync(broken.Id, Completed(.002m, 1000) with { Status = AiRequestStatus.Failed }, default));
        var query = new AiUsageQuery(time.AddMinutes(-1), time.AddMinutes(1), null, null, null);
        var report = await repository.AnalyzeAsync(query, new AiObservationOptions { MinimumSamples = 2 }, default);
        Assert.Equal(.006m, report.Totals.Cost);
        Assert.Equal(.002m, report.Totals.FailedCost);
        Assert.Equal(5, report.Totals.Dispatched);
        Assert.Equal(.8m, report.Totals.DispatchCoverage);
        Assert.Equal(.0015m, report.Totals.AveragePricedDispatchUsd);
        Assert.Equal(1, report.Totals.Unresolved);
        Assert.Equal(1, report.Totals.Overruns);
        Assert.Equal(.001m, report.Totals.OverrunAmount);
        Assert.Equal(.003m, report.Totals.Released);
        Assert.Equal(.0001m, report.Totals.CacheSavings);
        Assert.Equal(.0021m, report.Totals.CacheCounterfactualUsd);
        Assert.Equal(.4m, report.Totals.ReportedCachedRatio);
        Assert.Equal(110, report.Totals.P50Ms);
        Assert.Contains("Failures", report.Warnings);
        Assert.Empty((await repository.AnalyzeAsync(query with { From = time.AddMinutes(5), To = time.AddMinutes(6) }, new(), default)).Operations);

        var economics = await repository.AnalyzeRequestsAsync(query.From!.Value, query.To!.Value, 15, default);
        Assert.Equal(3, economics.Admitted);
        Assert.Equal(2, economics.Completed);
        Assert.Equal(1, economics.Delivered);
        Assert.Equal(1, economics.Abandoned);
        Assert.Equal(.004m, economics.AverageDeliveredUsd);
        Assert.Equal(.006m, economics.WorkloadPerDeliveredUsd);
        Assert.Equal(.002m, economics.NotSentCost);
        Assert.Equal(.001m, economics.RegenerationCost);
        Assert.Equal(.001m, economics.VerificationCost);
        Assert.Equal(190, economics.P50Ms);
        using var anonymous = fixture.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/api/admin/ai-usage/observability")).StatusCode);
        using var admin = await fixture.CreateAuthorizedClientAsync();
        var api = await admin.GetFromJsonAsync<AiOperationalAnalysis>("/api/admin/ai-usage/observability", fixture.JsonOptions);
        Assert.Equal(.006m, api!.Totals.Cost);
    }

    [Fact]
    public async Task Late_evidence_survives_verified_release_and_replay_without_changing_any_budget()
    {
        using var services = Services();
        var budgets = services.GetRequiredService<IAiBudgetRepository>();
        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var time = DateTimeOffset.UtcNow.AddHours(-2);
        var row = Row("TutorAgent", time, Guid.NewGuid(), .01m);
        Assert.True(await attempts.PrepareAsync(row, 1m, default));
        Assert.True(await attempts.MarkDispatchedAsync(row.Id, time, default));
        Assert.True(await budgets.ResolveAsync(row.Id,
            new(AiBudgetResolutionAction.VerifiedNoCharge, "Verified earlier evidence", "report-01"),
            "test-admin", DateTimeOffset.UtcNow, new(), default));
        var late = Completed(.006m, 500) with { Usage = new(100, 50, ProviderRequestId: "stub-late") };
        Assert.False(await attempts.FinalizeAsync(row.Id, late, default));
        Assert.False(await attempts.FinalizeAsync(row.Id, late with { CalculatedCost = .008m }, default));

        await using var db = Db();
        var saved = await db.AiUsageRecords.SingleAsync(x => x.Id == row.Id);
        Assert.Null(saved.EstimatedCostUsd);
        Assert.Null(saved.InputTokens);
        Assert.Equal(-.01m, saved.BudgetAdjustmentUsd);
        Assert.Contains("report-01", saved.BudgetResolutionJson);
        using var json = System.Text.Json.JsonDocument.Parse(saved.LateEvidenceJson!);
        Assert.True(json.RootElement.GetProperty("conflict").GetBoolean());
        Assert.Equal(.006m, json.RootElement.GetProperty("calculatedCost").GetDecimal());
        Assert.Contains("stub-late", saved.LateEvidenceJson);
        var spend = await db.Set<AiDailySpend>().SingleAsync();
        Assert.Equal(0m, spend.CommittedUsd);
        var audit = Assert.Single(await budgets.CommitmentsAsync(1, true, default));
        Assert.NotNull(audit.LateEvidenceJson);
        var acceptance = new AiLateAdjustmentInput("Confirmed the later data", "report-02");
        var amendments = await Task.WhenAll(
            budgets.ApplyLateAdjustmentAsync(row.Id, acceptance, "test-admin", DateTimeOffset.UtcNow, default),
            budgets.ApplyLateAdjustmentAsync(row.Id, acceptance, "test-admin", DateTimeOffset.UtcNow, default));
        Assert.Single(amendments, x => x);
        await db.Entry(saved).ReloadAsync();
        await db.Entry(spend).ReloadAsync();
        Assert.Equal(.006m, spend.CommittedUsd);
        Assert.Equal(.006m, saved.LateAdjustmentUsd);
        Assert.Contains("report-01", saved.BudgetResolutionJson);
        Assert.Contains("report-02", saved.LateAdjustmentJson);
        Assert.Null(saved.EstimatedCostUsd);
        var view = Assert.Single(await budgets.BudgetViewsAsync(AiBudgetSettings.UtcDay(time), new(), DateTimeOffset.UtcNow, default),
            x => x.Policy.Scope == AiBudgetScope.Global && x.Policy.Period == AiBudgetPeriod.Monthly);
        Assert.Equal(.006m, view.Totals.VerifiedAdjustmentUsd);
        Assert.Equal(0m, view.Totals.UnattributedUsd);
    }

    [Fact]
    public async Task Measures_synthetic_concurrent_admission_and_reporting()
    {
        using var services = Services();
        await using var db = Db();
        var now = DateTimeOffset.UtcNow;
        const int size = 6000;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO assistant_requests ("Id","CreatedAt","ActorHash","Query","Intent","Status","Answer","SourcesJson",
                "ExecutionsJson","DurationMs","InputTokens","OutputTokens","CostUsd","Retries","RetrievedChunks","DeliveryOutcome")
            SELECT (md5(i::text))::uuid, {now} - (1 + i % 120) * interval '1 minute', 'synthetic', 'synthetic',
                'Explain','Succeeded','','[]','[]',120 + i % 500,100,50,0.001,0,0,'ResponseCompleted'
            FROM generate_series(1,{size / 2}) i;
            INSERT INTO ai_usage_records (id,started_at,operation,model,status,duration_ms,input_tokens,output_tokens,
                estimated_cost_usd,request_id,"Provider","DispatchedAt","CompletedAt","ProviderDurationMs")
            SELECT (md5(('attempt' || i)::text))::uuid, p."CreatedAt", 'TutorAgent','synthetic','Succeeded',120,100,50,
                0.0005,p."Id"::text,'OpenAI',p."CreatedAt",p."CreatedAt" + interval '100 milliseconds',80 + i % 75
            FROM generate_series(1,{size}) i JOIN assistant_requests p ON p."Id" = (md5(((i+1)/2)::text))::uuid;
            """);

        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var store = services.GetRequiredService<MathArchive.Application.Assistant.IAssistantStore>();
        var options = new MathArchive.Application.Assistant.AssistantOptions
        {
            Spending = new() { Policies = [new(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, 30m)] }
        };
        await store.SaveSettingsAsync(options, default);
        var observations = services.GetRequiredService<IAiObservabilityRepository>();
        var scopeReporting = services.GetRequiredService<IAiBudgetRepository>();
        var usage = services.GetRequiredService<IAiUsageRepository>();
        var from = now.AddDays(-1);
        var query = new AiUsageQuery(from, now, null, null, null);
        var parentId = await db.Set<AssistantRequest>().Select(x => x.Id).FirstAsync();
        var admission = await MeasureAsync(async () =>
        {
            var accepted = await Task.WhenAll(Enumerable.Range(0, 12)
                .Select(_ => attempts.PrepareAsync(Row("TutorAgent", now, Guid.NewGuid(), .001m), 1m, default)));
            Assert.All(accepted, value => Assert.True(value));
        });
        var projection = await MeasureAsync(async () => Assert.Equal(10, (await scopeReporting.BudgetViewsAsync(
            AiBudgetSettings.UtcDay(now), options.Spending, now, default)).Count));
        var aggregation = await MeasureAsync(async () => Assert.Equal(size, (await observations.AnalyzeAsync(query, new(), default)).Totals.Attempts));
        var statistics = await MeasureAsync(async () => Assert.Equal(size / 2, (await store.StatisticsAsync(from, now, default)).Requests));
        var detail = await MeasureAsync(async () =>
        {
            Assert.NotNull(await store.RequestAsync(parentId, default));
            Assert.Equal(2, (await usage.GetHistoryAsync(new(null, null, null, null, null, RequestId: parentId.ToString()), default)).Items.Count);
        });
        var lockTiming = AiTelemetry.Snapshot().Single(x => x.Stage == "budget_lock");
        await db.Database.OpenConnectionAsync();
        await using var explain = db.Database.GetDbConnection().CreateCommand();
        explain.CommandText = "EXPLAIN SELECT operation, sum(estimated_cost_usd) FROM ai_usage_records GROUP BY operation";
        await using var plan = await explain.ExecuteReaderAsync();
        while (await plan.ReadAsync()) output.WriteLine(plan.GetString(0));
        output.WriteLine($"N={size} attempts + {size / 2} parents, 12 concurrent admits: {admission:F1} ms; projection: {projection:F1} ms; usage: {aggregation:F1} ms; stats: {statistics:F1} ms; detail: {detail:F1} ms; process lock P50/P95/P99 {lockTiming.P50Ms}/{lockTiming.P95Ms}/{lockTiming.P99Ms} ms, n={lockTiming.Count}.");
    }

    private static async Task<double> MeasureAsync(Func<Task> call)
    {
        var timer = Stopwatch.StartNew();
        await call();
        return timer.Elapsed.TotalMilliseconds;
    }

    private static AiAttemptCompletion Completed(decimal cost, long ms, string? price = null) =>
        new(AiRequestStatus.Succeeded, DateTimeOffset.UtcNow, ms, new(100, 50), cost, null, price, ms);

    private static AiUsageRecord Row(string name, DateTimeOffset time, Guid parent, decimal reserve)
    {
        var row = new AiUsageRecord(time, name, "synthetic", AiRequestStatus.Prepared, 0, null, null, null, null,
            parent.ToString(), null, null, null);
        row.PrepareOpenAi(null, 1, reserve, .15m, .60m);
        row.AllocateBudget(AiBudgetSettings.ScopeFor(name).ToString());
        return row;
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

    private MathArchiveDbContext Db() => new(new DbContextOptionsBuilder<MathArchiveDbContext>().UseNpgsql(fixture.ConnectionString).Options);
}
