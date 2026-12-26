using System.Text.Json;
using System.Data.Common;
using MathArchive.Application;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class AiFinOpsRemediationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    private static readonly DateTimeOffset Historical = new(2026, 7, 15, 12, 0, 0, TimeSpan.Zero);
    private static readonly DateOnly Day = AiBudgetSettings.UtcDay(Historical);

    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Populated_upgrade_deducts_only_supported_overlap_and_admits_against_corrected_totals()
    {
        await using var db = Db();
        var migrator = db.GetService<IMigrator>();
        var historical = Guid.NewGuid();
        var admin = Guid.NewGuid();
        var other = Guid.NewGuid();
        try
        {
            await migrator.MigrateAsync("20261219120000_AddDocumentActivation");
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO ai_daily_spend ("Day", "CommittedUsd") VALUES ({Day}, 0.03);
                INSERT INTO ai_usage_records (id, started_at, operation, model, status, duration_ms, estimated_cost_usd, admin_id)
                VALUES ({historical}, {Historical}, 'TutorAgent', 'synthetic', 'Succeeded', 20, 0.03, NULL);
                """);
            await migrator.MigrateAsync("20261225140000_AddAiBudgetManagement");
            await migrator.MigrateAsync("20261225215035_AddAiProviderReconciliation");
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO ai_usage_records (id, started_at, operation, model, status, duration_ms,
                    "Provider", "DispatchedAt", "ReservationDay", "ReservationUsd", "BudgetScope", "BudgetResolutionAction",
                    "BudgetResolutionJson", "BudgetAdjustmentUsd", "LateEvidenceJson", "PricingQuoteJson")
                VALUES ({other}, {Historical}, 'TutorAgent', 'synthetic', 'Failed', 20,
                    'OpenAI', {Historical}, {Day}, 0.04, 'Assistant', 'VerifiedNoCharge',
                    jsonb_build_object('retainedUsd',0,'reason','previous decision'), -0.04,
                    jsonb_build_object('case','previous evidence'), jsonb_build_object('case','previous quote'));
                """);
        }
        finally { await migrator.MigrateAsync(); }
        Assert.False(db.Database.HasPendingModelChanges());
        var original = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == historical);
        var saved = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == other);
        Assert.Contains("previous decision", saved.BudgetResolutionJson);
        Assert.Contains("previous evidence", saved.LateEvidenceJson);
        Assert.Contains("previous quote", saved.PricingQuoteJson);
        Assert.Equal(.04m, saved.ReservationUsd);
        Assert.Equal(-.04m, saved.BudgetAdjustmentUsd);
        Assert.Null(saved.PendingCompletionJson);

        using var services = Services();
        await using var scope = services.CreateAsyncScope();
        var budgets = scope.ServiceProvider.GetRequiredService<IAiBudgetRepository>();
        var attempts = scope.ServiceProvider.GetRequiredService<IAiAttemptRepository>();
        var store = services.GetRequiredService<IAssistantStore>();
        var initial = (await budgets.BudgetViewsAsync(Day, new(), Historical, default))
            .Where(x => x.Policy.Scope == AiBudgetScope.Global).ToArray();
        Assert.All(initial, x => Assert.Equal(.03m, x.Totals.CommittedUsd));
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE ai_daily_spend SET "CommittedUsd" = .08 WHERE "Day" = {Day};
            INSERT INTO ai_usage_records (id,started_at,operation,model,status,duration_ms,estimated_cost_usd,admin_id)
            VALUES ({admin},{Historical},'MaterialAnalysis','synthetic','Succeeded',20,.01,'teacher');
            """);
        var canonical = Attempt(Historical, .02m);
        Assert.True(await attempts.PrepareAsync(canonical, 1, default));
        Assert.True(await attempts.MarkDispatchedAsync(canonical.Id, Historical, default));
        Assert.True(await attempts.FinalizeAsync(canonical.Id, new(AiRequestStatus.Succeeded, Historical, 20, new(100, 20), .02m, null), default));

        var settings = new AssistantOptions { Spending = new() { Policies = [
            new(AiBudgetScope.Global, AiBudgetPeriod.Daily, AiBudgetMode.Hard, .12m),
            new(AiBudgetScope.Global, AiBudgetPeriod.Monthly, AiBudgetMode.Hard, .12m)] } };
        await store.SaveSettingsAsync(settings, default);
        var views = await budgets.BudgetViewsAsync(Day, settings.Spending, Historical, default);
        Assert.All(views.Where(x => x.Policy.Scope == AiBudgetScope.Global), x =>
        {
            Assert.Equal(.06m, x.Totals.CalculatedUsd);
            Assert.Equal(.03m, x.Totals.LegacyOverlapUsd);
            Assert.Equal(.05m, x.Totals.UnattributedUsd);
            Assert.Equal(.11m, x.Totals.CommittedUsd);
        });
        Assert.All(views.Where(x => x.Policy.Scope == AiBudgetScope.MaterialAnalysis),
            x => Assert.Equal(.01m, x.Totals.CommittedUsd));
        var admission = await Task.WhenAll(Enumerable.Range(0, 5)
            .Select(_ => attempts.PrepareAsync(Attempt(Historical, .005m), 1, default)));
        Assert.Equal(2, admission.Count(x => x));
        var unchanged = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == historical);
        Assert.Equal(original.EstimatedCostUsd, unchanged.EstimatedCostUsd);
        Assert.Null(unchanged.ReservationDay);
        Assert.Null(unchanged.LegacyEstimateJson);
    }

    [Fact]
    public async Task Partial_legacy_counter_match_stays_uncertain_and_other_utc_days_do_not_offset_it()
    {
        await using var db = Db();
        db.Add(new AiUsageRecord(Historical, "TutorAgent", "synthetic", AiRequestStatus.Succeeded,
            20, 100, 20, 120, 200, null, null, .03m, null));
        await db.SaveChangesAsync();
        var tomorrow = Day.AddDays(1);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO ai_daily_spend ("Day", "CommittedUsd") VALUES ({Day}, .01), ({tomorrow}, .06);
            """);
        using var services = Services();
        var views = await services.GetRequiredService<IAiBudgetRepository>().BudgetViewsAsync(Day, new(), Historical, default);
        var global = views.Where(x => x.Policy.Scope == AiBudgetScope.Global).ToArray();
        Assert.All(global, x => Assert.Equal(0m, x.Totals.LegacyOverlapUsd));
        Assert.Equal(.01m, global.Single(x => x.Policy.Period == AiBudgetPeriod.Daily).Totals.UnattributedUsd);
        Assert.Equal(.07m, global.Single(x => x.Policy.Period == AiBudgetPeriod.Monthly).Totals.UnattributedUsd);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Transient_settlement_or_lost_commit_ack_reuses_one_provider_result(bool afterCommit)
    {
        var interrupt = new SettlementInterrupt(afterCommit);
        using var services = Services(interceptors: [interrupt]);
        await using var scope = services.CreateAsyncScope();
        var store = services.GetRequiredService<IAssistantStore>();
        var settings = new AssistantOptions { Enabled = true };
        await store.SaveSettingsAsync(settings, default);
        var provider = new StubProvider(() => interrupt.Armed = true);
        var accounting = scope.ServiceProvider.GetRequiredService<AiAttemptAccounting>();
        var paid = new PaidAiService(store, provider, provider,
            Microsoft.Extensions.Options.Options.Create(new OpenAiOptions { Model = "synthetic" }), accounting);
        var context = new AssistantContext(new AssistantQuery("synthetic exercise", null, null, null), settings, Guid.NewGuid());
        var result = await paid.GenerateAsync(context, "TutorAgent", "synthetic", "instruction", "question", default);
        Assert.Equal("synthetic answer", result.Text);
        Assert.Equal(1, interrupt.Faults);
        Assert.Equal(1, provider.Calls);
        await using var db = Db();
        var row = await db.AiUsageRecords.AsNoTracking().SingleAsync();
        Assert.Equal(AiRequestStatus.Succeeded, row.Status);
        Assert.Equal(.00014m, row.EstimatedCostUsd);
        Assert.Equal(.00014m, Assert.Single(context.Executions).CostUsd);
        Assert.NotNull(row.SettlementEvidenceId);
        Assert.Contains("synthetic-provider", row.PricingResultJson);
        Assert.Null(row.PendingCompletionJson);
        Assert.Equal(.00014m, await db.Set<AiDailySpend>().Select(x => x.CommittedUsd).SingleAsync());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    public async Task Persistent_write_failure_stages_evidence_and_restart_replay_competes_safely(int resolutionTiming)
    {
        var at = DateTimeOffset.UtcNow.AddHours(-2);
        await using var db = Db();
        Guid id;
        decimal reserve;
        using (var services = Services())
        {
            var accounting = services.GetRequiredService<AiAttemptAccounting>();
            var quote = accounting.Quote("TutorAgent", "synthetic", 1000, 100) with { At = at };
            var row = (await accounting.StartAsync("TutorAgent", "synthetic", null, null, null, 1, quote, 1, default))!;
            id = row.Id;
            reserve = row.ReservationUsd!.Value;
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE ai_usage_records ADD CONSTRAINT audit_reject_cost CHECK (estimated_cost_usd IS NULL)");
            try
            {
                Assert.Null(await accounting.FinishAsync(row, AiRequestStatus.Succeeded, ProviderUsage(), null));
                var staged = await db.AiUsageRecords.AsNoTracking().SingleAsync();
                Assert.Equal(AiRequestStatus.Dispatched, staged.Status);
                Assert.Null(staged.PricingResultJson);
                Assert.Contains("synthetic-provider", staged.PendingCompletionJson);
                Assert.Equal(reserve, await db.Set<AiDailySpend>().Select(x => x.CommittedUsd).SingleAsync());
                // The persistent constraint failure is parked after one replay.
                await ((AiUsageRepository)services.GetRequiredService<IAiAttemptRepository>())
                    .RecoverPendingCompletionsAsync(false, default);
                Assert.Null((await db.AiUsageRecords.AsNoTracking().SingleAsync()).PendingCompletionRetryAt);
            }
            finally { await db.Database.ExecuteSqlRawAsync("ALTER TABLE ai_usage_records DROP CONSTRAINT audit_reject_cost"); }
        }
        using var restarted = Services();
        using var peer = Services();
        using var administrator = Services();
        var recovery = (AiUsageRepository)restarted.GetRequiredService<IAiAttemptRepository>();
        var simultaneous = (AiUsageRepository)peer.GetRequiredService<IAiAttemptRepository>();
        var budget = administrator.GetRequiredService<IAiBudgetRepository>();
        Task<bool> Resolve() => budget.ResolveAsync(id,
            new(AiBudgetResolutionAction.AcceptUncertainty, "confirmed uncertainty", null),
            "teacher", DateTimeOffset.UtcNow.AddHours(1), new(), default);
        if (resolutionTiming == 1) Assert.True(await Resolve());
        using var sameCompletion = System.Text.Json.JsonDocument.Parse((await db.AiUsageRecords.AsNoTracking().SingleAsync()).PendingCompletionJson!);
        var options = new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web);
        options.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter());
        var completion = sameCompletion.RootElement.Deserialize<AiAttemptCompletion>(options)!;
        var replay = recovery.RecoverPendingCompletionsAsync(true, default);
        var finalize = simultaneous.FinalizeAsync(id, completion, default);
        var resolve = resolutionTiming == 2 ? Resolve() : Task.FromResult(resolutionTiming == 1);
        await Task.WhenAll(replay, finalize, resolve);

        var saved = await db.AiUsageRecords.AsNoTracking().SingleAsync();
        Assert.Null(saved.PendingCompletionJson);
        if (await resolve)
        {
            Assert.Null(saved.EstimatedCostUsd);
            Assert.Contains("synthetic-provider", saved.LateEvidenceJson);
            Assert.Equal(reserve, await db.Set<AiDailySpend>().Select(x => x.CommittedUsd).SingleAsync());
            var outcomes = await Task.WhenAll(recovery.ApplyLateAdjustmentAsync(id, new("accepted", "export"), "teacher", at, default),
                simultaneous.ApplyLateAdjustmentAsync(id, new("accepted", "export"), "teacher", at, default));
            Assert.Single(outcomes, x => x);
        }
        else
        {
            Assert.Equal(.00014m, saved.EstimatedCostUsd);
            Assert.Contains("synthetic-provider", saved.PricingResultJson);
            Assert.Equal(completion.EvidenceId, saved.SettlementEvidenceId);
        }
        Assert.Equal(.00014m, await db.Set<AiDailySpend>().Select(x => x.CommittedUsd).SingleAsync());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    public async Task Compatible_late_evidence_is_monotonic_and_conflicting_payloads_keep_their_audit(int order)
    {
        using var services = Services();
        using var peer = Services();
        var accounting = services.GetRequiredService<AiAttemptAccounting>();
        var budgets = services.GetRequiredService<IAiBudgetRepository>();
        var ledger = services.GetRequiredService<IAiAttemptRepository>();
        var row = Attempt(Historical, .001m);
        Assert.True(await ledger.PrepareAsync(row, 1, default));
        Assert.True(await ledger.MarkDispatchedAsync(row.Id, Historical, default));
        Assert.True(await budgets.ResolveAsync(row.Id, new(AiBudgetResolutionAction.VerifiedNoCharge, "old conclusion", "old report"),
            "teacher", Historical.AddHours(1), new(), default));
        var weak = new ObservedAiUsage(100, null, ProviderRequestId: "synthetic-provider");
        Task<decimal?> Partial() => accounting.FinishAsync(row, AiRequestStatus.Failed, weak, null);
        Task<decimal?> Full() => peer.GetRequiredService<AiAttemptAccounting>().FinishAsync(row, AiRequestStatus.Succeeded, ProviderUsage(), null);
        if (order == 1) await Task.WhenAll(Partial(), Full());
        else if (order == 2) { await Full(); await Partial(); }
        else
        {
            await Partial();
            await accounting.FinishAsync(row, AiRequestStatus.Succeeded,
                ProviderUsage() with { ProviderRequestId = "different-before-amendment" }, null);
            Assert.False(await budgets.ApplyLateAdjustmentAsync(row.Id, new("not correlated", "other report"),
                "teacher", Historical, default));
            await Full();
        }
        await Full();
        await Partial();
        await accounting.FinishAsync(row, AiRequestStatus.Succeeded, ProviderUsage() with { Input = 110, Total = 130 }, null);
        await accounting.FinishAsync(row, AiRequestStatus.Succeeded, ProviderUsage() with { ProviderRequestId = "unrelated" }, null);
        var adjustment = new AiLateAdjustmentInput("confirmed", "new report");
        Assert.True(await budgets.ApplyLateAdjustmentAsync(row.Id, adjustment, "teacher", Historical, default));
        await accounting.FinishAsync(row, AiRequestStatus.Succeeded, ProviderUsage() with { Input = 120, Total = 140 }, null);
        Assert.False(await budgets.ApplyLateAdjustmentAsync(row.Id, adjustment, "teacher", Historical, default));

        await using var db = Db();
        var saved = await db.AiUsageRecords.AsNoTracking().SingleAsync();
        Assert.Contains("old report", saved.BudgetResolutionJson);
        if (order == 0)
        {
            Assert.Contains("Partial", saved.LateEvidenceJson);
            Assert.Contains("Priceable", saved.LateEvidenceAmendmentJson);
            Assert.Contains("different-before-amendment", saved.LateEvidenceConflictJson);
        }
        if (order == 2)
        {
            Assert.Contains("Priceable", saved.LateEvidenceJson);
            Assert.Null(saved.LateEvidenceAmendmentJson);
        }
        Assert.Contains("unrelated", saved.LateEvidenceConflictJson);
        Assert.Contains("new report", saved.LateAdjustmentJson);
        Assert.Equal(.00014m, saved.LateAdjustmentUsd);
        Assert.Null(saved.EstimatedCostUsd);
    }

    [Fact]
    public async Task Legacy_backfill_preserves_old_amounts_and_only_snapshots_supported_new_estimates()
    {
        await using var db = Db();
        db.AddRange(Legacy("MaterialAnalysis", .75m), Legacy("MaterialAnalysis", null),
            Legacy("ImagePosterTransformation", null), Legacy("UnknownOperation", null));
        await db.SaveChangesAsync();
        using var services = Services();
        using var changed = Services(inputRate: "3");
        Assert.Equal(1, (await services.GetRequiredService<AiUsageService>().RecalculateMissingCostsAsync(default)).Updated);
        Assert.Equal(0, (await changed.GetRequiredService<AiUsageService>().RecalculateMissingCostsAsync(default)).Updated);
        var rows = await db.AiUsageRecords.AsNoTracking().ToListAsync();
        Assert.Null(rows.Single(r => r.EstimatedCostUsd == .75m).LegacyEstimateJson);
        var estimate = rows.Single(r => r.LegacyEstimateJson != null);
        Assert.Equal(.00014m, estimate.EstimatedCostUsd);
        Assert.Contains("CurrentStandardRates", estimate.LegacyEstimateJson);
        Assert.Contains("estimatedAt", estimate.LegacyEstimateJson);
        Assert.Null(estimate.PricingQuoteJson);
        Assert.Null(estimate.PricingResultJson);
        Assert.Equal(2, rows.Count(r => r.EstimatedCostUsd is null));
        var history = await services.GetRequiredService<AiUsageService>().GetHistoryAsync(new(null, null, null, null, null), default);
        Assert.Equal("LegacyCurrentEstimate", history.Items.Single(x => x.Id == estimate.Id).CostStatus);
    }

    private static AiUsageRecord Legacy(string operation, decimal? amount) =>
        new(Historical, operation, "synthetic", AiRequestStatus.Succeeded, 1, 100, 20, 120, 200, null, null, amount, "teacher");

    private static AiUsageRecord Attempt(DateTimeOffset at, decimal reserve)
    {
        var row = new AiUsageRecord(at, "TutorAgent", "synthetic", AiRequestStatus.Prepared, 0, null, null, null, null, null, null, null, null);
        row.PrepareOpenAi(null, 1, reserve, 1, 2,
            """{"tariff":{"model":"synthetic","operation":"Responses","version":"test","input":1,"output":2}}""");
        row.AllocateBudget(nameof(AiBudgetScope.Assistant));
        return row;
    }

    private static ObservedAiUsage ProviderUsage() => new(100, 20, 120, "synthetic-provider", "synthetic");

    private ServiceProvider Services(string inputRate = "1", IInterceptor[]? interceptors = null)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:DefaultConnection"] = fixture.ConnectionString,
            ["OpenAI:Pricing:synthetic:InputPerMillionTokensUsd"] = inputRate,
            ["OpenAI:Pricing:synthetic:OutputPerMillionTokensUsd"] = "2"
        }).Build();
        var services = new ServiceCollection().AddLogging().AddApplication().AddInfrastructure(config, runHostedServices: false);
        if (interceptors is not null)
            services.AddDbContext<MathArchiveDbContext>(options => options.AddInterceptors(interceptors));
        return services.BuildServiceProvider();
    }

    private MathArchiveDbContext Db() => new(new DbContextOptionsBuilder<MathArchiveDbContext>().UseNpgsql(fixture.ConnectionString).Options);

    private sealed class StubProvider(Action beforeReturn) : IAssistantProvider, IEmbeddingService
    {
        public int Calls { get; private set; }
        public Task<ProviderResult> GenerateAsync(string model, string instructions, string input, int maxOutputTokens, CancellationToken ct)
        {
            Calls++;
            beforeReturn();
            return Task.FromResult(new ProviderResult("synthetic answer", 100, 20, ProviderUsage()));
        }

        public Task<EmbeddingResult> EmbedAsync(string model, string text, CancellationToken ct) => throw new NotSupportedException();
    }

    private sealed class SettlementInterrupt(bool afterCommit) : DbTransactionInterceptor
    {
        public bool Armed { get; set; }
        public int Faults { get; private set; }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            if (!afterCommit) Interrupt();
            return base.TransactionCommittingAsync(transaction, eventData, result, cancellationToken);
        }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (afterCommit) Interrupt();
            return base.TransactionCommittedAsync(transaction, eventData, cancellationToken);
        }

        private void Interrupt()
        {
            if (!Armed) return;
            Armed = false;
            Faults++;
            throw new TimeoutException("Synthetic PostgreSQL acknowledgement failure.");
        }
    }
}
