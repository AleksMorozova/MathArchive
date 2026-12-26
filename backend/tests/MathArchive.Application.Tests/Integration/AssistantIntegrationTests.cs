using MathArchive.Application;
using MathArchive.Application.Assistant;
using MathArchive.Application.Ai;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using MathArchive.Domain.Documents;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class AssistantIntegrationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    public async Task InitializeAsync()
    {
        await fixture.ResetAsync();
        await using var db = Context();
        await db.Set<AssistantRequest>().ExecuteDeleteAsync();
        await db.Set<AssistantSetting>().ExecuteDeleteAsync();
        await db.Set<AiDailySpend>().ExecuteDeleteAsync();
    }
    public Task DisposeAsync() => Task.CompletedTask;
    private MathArchiveDbContext Context() => new(new DbContextOptionsBuilder<MathArchiveDbContext>().UseNpgsql(fixture.ConnectionString).Options);
    private ServiceProvider Services()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
            ["ConnectionStrings:DefaultConnection"] = fixture.ConnectionString,
            ["OpenAI:Model"] = "test", ["Pricing:test:InputPerMillionTokensUsd"] = "0.1", ["Pricing:test:OutputPerMillionTokensUsd"] = "0.5",
            ["Pricing:text-embedding-3-small:InputPerMillionTokensUsd"] = "0.02", ["Pricing:text-embedding-3-small:OutputPerMillionTokensUsd"] = "0"
        }).Build();
        var services = new ServiceCollection().AddLogging().AddApplication().AddInfrastructure(config);
        var fake = new AssistantTests.FakeProvider();
        services.AddSingleton(fake);
        services.AddSingleton<IAssistantProvider>(fake); services.AddSingleton<IEmbeddingService>(fake);
        return services.BuildServiceProvider();
    }
    private static Document Material(int? grade, string title = "Похідна") => new(title, "Опис", grade, "Похідна", DocumentType.Test,
        "test.pdf", "test.pdf", "application/pdf", 100, DateTimeOffset.UtcNow);

    [Fact]
    public async Task Public_status_is_minimal_and_setting_toggles_preserve_the_stored_corpus()
    {
        Guid id, chunkId;
        await using (var db = Context())
        {
            var document = Material(10); id = document.Id;
            var chunk = new RagChunk { MaterialId = id, Content = "Похідна x² — 2x", EmbeddingModel = "text-embedding-3-small", Embedding = [1, 0], ContentHash = "existing-hash" };
            chunkId = chunk.Id;
            db.Add(document); db.Add(chunk);
            db.Add(new RagIndexState { MaterialId = id, Status = "Indexed", ExtractedText = "Похідна x² — 2x", ExtractionStatus = "Extracted" });
            await db.SaveChangesAsync();
        }
        using var admin = await fixture.CreateAuthorizedClientAsync(); using var anonymous = fixture.CreateClient();
        foreach (var settings in new[] { new AssistantOptions { Enabled = false, RagEnabled = true },
            new AssistantOptions { Enabled = true, RagEnabled = false }, new AssistantOptions { Enabled = false, RagEnabled = false } })
        {
            Assert.Equal(HttpStatusCode.NoContent, (await admin.PutAsJsonAsync("/api/admin/assistant/settings", settings)).StatusCode);
            using var status = JsonDocument.Parse(await anonymous.GetStringAsync("/api/assistant/status"));
            Assert.Equal(settings.Enabled, status.RootElement.GetProperty("enabled").GetBoolean());
            Assert.Equal(new[] { "enabled", "maxPromptLength" }, status.RootElement.EnumerateObject().Select(x => x.Name).OrderBy(x => x).ToArray());
            await using var db = Context();
            var state = await db.Set<RagIndexState>().SingleAsync();
            Assert.Equal("Indexed", state.Status); Assert.Equal("Похідна x² — 2x", state.ExtractedText);
            Assert.Equal(chunkId, (await db.Set<RagChunk>().SingleAsync()).Id);
            if (!settings.Enabled)
                Assert.Equal(HttpStatusCode.ServiceUnavailable, (await anonymous.PostAsJsonAsync("/api/assistant/query", new AssistantQuery("Поясни похідну"))).StatusCode);
            Assert.Equal(0, await db.AiUsageRecords.CountAsync());
        }
    }
    [Fact]
    public async Task RAG_controls_remain_AdminOnly_with_public_assistant_disabled()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        await admin.PutAsJsonAsync("/api/admin/assistant/settings", new AssistantOptions { Enabled = false, RagEnabled = true });
        using var anonymous = fixture.CreateClient(); using var forbidden = fixture.CreateForbiddenClient();
        foreach (var path in new[] { "rag/pending", "rag/reindex", "rag/vision", $"rag/materials/{Guid.NewGuid()}/retry", $"rag/materials/{Guid.NewGuid()}/vision" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsync("/api/admin/assistant/" + path, null)).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await forbidden.PostAsync("/api/admin/assistant/" + path, null)).StatusCode);
        }
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/admin/assistant/rag/status")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/api/admin/assistant/rag/status")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await forbidden.GetAsync("/api/admin/assistant/rag/status")).StatusCode);
    }

    [Fact]
    public async Task Admin_endpoints_enforce_existing_policy_and_disabled_query_never_calls_provider()
    {
        using var anon = fixture.CreateClient();
        using var forbidden = fixture.CreateForbiddenClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync("/api/admin/assistant/settings")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await forbidden.GetAsync("/api/admin/assistant/settings")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await anon.PostAsJsonAsync("/api/assistant/query", new AssistantQuery("Поясни тему"))).StatusCode);
        using var admin = await fixture.CreateAuthorizedClientAsync();
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/admin/assistant/settings")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PutAsJsonAsync("/api/admin/assistant/settings", new AssistantOptions { TopK = 0 })).StatusCode);
    }
    [Fact]
    public async Task Concurrent_daily_reservations_cannot_exceed_budget_and_survive_store_recreation()
    {
        using var services = Services(); var store = services.GetRequiredService<IAssistantStore>();
        var day = DateOnly.FromDateTime(DateTime.UtcNow);
        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var reservations = await Task.WhenAll(Enumerable.Range(0, 30).Select(_ => attempts.PrepareAsync(
            CreateAttempt(0.04m), 1m, default)));
        Assert.Equal(25, reservations.Count(x => x)); Assert.Equal(1m, await store.DailySpendAsync(day, default));
        using var second = Services();
        Assert.False(await second.GetRequiredService<IAiAttemptRepository>().PrepareAsync(CreateAttempt(0.01m), 1m, default));
        await using var db = Context();
        Assert.Equal(25, await db.AiUsageRecords.CountAsync(x => x.Status == AiRequestStatus.Prepared));
    }
    private static AiUsageRecord CreateAttempt(decimal reservation, DateTimeOffset? started = null, string? request = null)
    {
        var attempt = new AiUsageRecord(started ?? DateTimeOffset.UtcNow, "TutorAgent", "test", AiRequestStatus.Prepared,
            0, null, null, null, null, request, null, null, null);
        attempt.PrepareOpenAi(null, 1, reservation, 0.10m, 0.50m);
        return attempt;
    }

    [Fact]
    public async Task Database_budget_rejection_does_not_dispatch_or_leave_an_attempt()
    {
        using var services = Services();
        var store = services.GetRequiredService<IAssistantStore>();
        await store.SaveSettingsAsync(new AssistantOptions
        {
            Enabled = true,
            RagEnabled = false,
            GeneralKnowledgeFallback = true,
            DailyBudgetUsd = 0
        }, default);
        var failure = await Assert.ThrowsAsync<AssistantException>(() => services.GetRequiredService<AssistantOrchestrator>()
            .QueryAsync(new("Поясни похідні"), "actor", default));
        Assert.Equal("DailyBudget", failure.Category);
        Assert.Equal(0, services.GetRequiredService<AssistantTests.FakeProvider>().Calls);
        await using var db = Context();
        Assert.False(await db.AiUsageRecords.AnyAsync());
        Assert.Equal(0, await store.DailySpendAsync(DateOnly.FromDateTime(DateTime.UtcNow), default));
    }

    [Fact]
    public async Task Duplicate_attempt_insert_rolls_back_reservation_and_concurrent_settlement_applies_once()
    {
        using var services = Services();
        var attempts = services.GetRequiredService<IAiAttemptRepository>();
        var store = services.GetRequiredService<IAssistantStore>();
        var parent = new AssistantRequest { Query = "Synthetic question", ActorHash = "test" };
        await store.SaveRequestAsync(parent, default);
        var attempt = CreateAttempt(0.04m, request: parent.Id.ToString());
        var day = attempt.ReservationDay!.Value;
        Assert.True(await attempts.PrepareAsync(attempt, 1m, default));
        await Assert.ThrowsAsync<DbUpdateException>(() => attempts.PrepareAsync(attempt, 1m, default));
        Assert.Equal(0.04m, await store.DailySpendAsync(day, default));

        var completed = new AiAttemptCompletion(AiRequestStatus.Failed, DateTimeOffset.UtcNow, 15,
            new(100, 20, 120, "provider-id", "test-snapshot", 200), 0.00002m, "InvalidResponse");
        Assert.False(await attempts.FinalizeAsync(attempt.Id, completed, default));
        Assert.True(await attempts.MarkDispatchedAsync(attempt.Id, DateTimeOffset.UtcNow, default));
        Assert.False(await attempts.MarkDispatchedAsync(attempt.Id, DateTimeOffset.UtcNow, default));

        Assert.Throws<InvalidOperationException>(() => attempt.PrepareOpenAi(null, 2, 0.04m, null, null));
        await Assert.ThrowsAsync<ArgumentException>(() => attempts.FinalizeAsync(attempt.Id,
            completed with { Status = AiRequestStatus.Prepared }, default));
        await Assert.ThrowsAsync<Npgsql.PostgresException>(() =>
            attempts.FinalizeAsync(attempt.Id, completed with { CalculatedCost = 10_000_000_000m }, default));
        Assert.Equal(0.04m, await store.DailySpendAsync(day, default));

        using var restarted = Services();
        var second = restarted.GetRequiredService<IAiAttemptRepository>();
        var results = await Task.WhenAll(
            attempts.FinalizeAsync(attempt.Id, completed, default),
            second.FinalizeAsync(attempt.Id, completed, default));
        Assert.Single(results, updated => updated);
        Assert.False(await second.FinalizeAsync(attempt.Id, completed with { CalculatedCost = 0 }, default));
        Assert.Equal(0.00002m, await store.DailySpendAsync(day, default));

        await using var db = Context();
        var history = await db.AiUsageRecords.SingleAsync(x => x.Id == attempt.Id);
        Assert.Equal(0.00002m, history.EstimatedCostUsd);
        Assert.Equal(0.10m, history.InputRateUsd);
        Assert.Equal("test-snapshot", history.ReturnedModel);
        Assert.Equal(AiRequestStatus.Failed, history.Status);
        parent.Status = "Succeeded";
        parent.Query = null!;
        await Assert.ThrowsAsync<DbUpdateException>(() => store.SaveRequestAsync(parent, default));
        Assert.Equal("Started", (await store.RequestAsync(parent.Id, default))!.Status);
        Assert.Equal(0.00002m, (await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == attempt.Id)).EstimatedCostUsd);
    }

    [Fact]
    public async Task Versioned_settlement_persists_requested_and_returned_tariffs_and_replays_safely()
    {
        using var services = Services();
        var repo = services.GetRequiredService<IAiAttemptRepository>();
        var clock = new PricingClock(DateTimeOffset.UtcNow);
        var requested = new OpenAiTariff
        {
            Model = "gpt-4o-mini", Operation = OpenAiOperation.Responses, Version = "standard-v1",
            EffectiveFrom = clock.UtcNow.AddDays(-1), EffectiveTo = clock.UtcNow.AddDays(1), Input = 0.15m,
            CachedInput = 0.075m, Output = 0.60m
        };
        var returned = requested with { Model = "gpt-4.1-mini", Version = "returned-v1", Output = 1.60m };
        var later = returned with { Version = "returned-v2", EffectiveFrom = requested.EffectiveTo, EffectiveTo = null, Output = 2m };
        var calculator = new OpenAiUsageCostCalculator(Microsoft.Extensions.Options.Options.Create(new OpenAiOptions
        {
            Tariffs = [requested, returned, later]
        }));
        var accounting = new AiAttemptAccounting(repo, calculator, clock,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<AiAttemptAccounting>.Instance);
        var quote = accounting.Quote("TutorAgent", requested.Model, 100, 100);
        var row = (await accounting.StartAsync("TutorAgent", requested.Model, Guid.NewGuid().ToString(),
            null, null, 1, quote, 1m, default))!;
        clock.UtcNow = requested.EffectiveTo!.Value.AddSeconds(1);
        var usage = new ObservedAiUsage(100, 100, 200, ReturnedModel: returned.Model, Details: new(CachedInput: 0));
        var cost = await accounting.FinishAsync(row, AiRequestStatus.Succeeded, usage, null);
        Assert.Equal(0.00017500m, cost);
        Assert.Null(await accounting.FinishAsync(row, AiRequestStatus.Succeeded, usage, null));
        Assert.Equal(cost, await services.GetRequiredService<IAssistantStore>().DailySpendAsync(row.ReservationDay!.Value, default));
        await using var db = Context();
        var stored = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == row.Id);
        Assert.Contains("standard-v1", stored.PricingQuoteJson);
        Assert.Contains("returned-v1", stored.PricingResultJson);
        Assert.DoesNotContain("returned-v2", stored.PricingResultJson);
        Assert.Equal(cost, stored.EstimatedCostUsd);
        using var snapshot = JsonDocument.Parse(stored.PricingResultJson!);
        var version = snapshot.RootElement.GetProperty("result").GetProperty("exceededReservation");
        Assert.True(version.GetBoolean());
        var prices = snapshot.RootElement.GetProperty("result").GetProperty("lines");
        var reproduced = decimal.Round(prices.EnumerateArray().Sum(line =>
            line.GetProperty("tokens").GetInt32() * line.GetProperty("rate").GetDecimal() / 1_000_000m),
            8, MidpointRounding.ToEven);
        Assert.Equal(cost, reproduced);
        var data = await services.GetRequiredService<IAiUsageRepository>().GetSummaryAsync(new(null, null, null, null, null), default);
        Assert.Equal(cost, data.Accounting!.CalculatedUsd);

        var unpriced = (await accounting.StartAsync("MaterialAnalysis", requested.Model, null, "admin",
            null, 1, null, null, default))!;
        Assert.Null(await accounting.FinishAsync(unpriced, AiRequestStatus.Succeeded, usage with { ReturnedModel = "unknown" }, null));
        var report = services.GetRequiredService<IAiUsageRepository>();
        var legacyPricing = new OpenAiUsageCostCalculator(Microsoft.Extensions.Options.Options.Create(new OpenAiOptions
        {
            Pricing = new() { [requested.Model] = new() { InputPerMillionTokensUsd = 1m, OutputPerMillionTokensUsd = 1m } }
        }));
        Assert.Equal(0, (await report.RecalculateMissingCostsAsync(legacyPricing, default)).Updated);
        var unknown = await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == unpriced.Id);
        Assert.Null(unknown.EstimatedCostUsd);
        Assert.Contains("ModelMismatch", unknown.PricingResultJson);
        Assert.Equal(cost, (await db.AiUsageRecords.AsNoTracking().SingleAsync(x => x.Id == row.Id)).EstimatedCostUsd);
    }

    private sealed class PricingClock(DateTimeOffset now) : MathArchive.Application.Common.IClock
    {
        public DateTimeOffset UtcNow { get; set; } = now;
    }

    [Fact]
    public async Task Stale_dispatch_remains_visible_and_excluded_from_backfill_after_restart()
    {
        var started = DateTimeOffset.UtcNow.AddHours(-1);
        var stale = CreateAttempt(0.02m, started);
        using (var services = Services())
        {
            var attempts = services.GetRequiredService<IAiAttemptRepository>();
            Assert.True(await attempts.PrepareAsync(stale, 1m, default));
            Assert.True(await attempts.MarkDispatchedAsync(stale.Id, started, default));
        }

        using var restarted = Services();
        var usage = restarted.GetRequiredService<IAiUsageRepository>();
        var query = new AiUsageQuery(started.AddMinutes(-1), null, null, null, "TutorAgent");
        var history = Assert.Single((await usage.GetHistoryAsync(query, default)).Items);
        Assert.True(history.Unresolved);
        Assert.Null(history.InputTokens);
        Assert.Null(history.EstimatedCostUsd);
        Assert.Equal(0.02m, history.ReservedUsd);
        var report = (await usage.GetSummaryAsync(query, default)).Accounting!;
        Assert.Equal(1, report.Unresolved);
        Assert.Equal(0.02m, report.HeldReservationUsd);
        Assert.Null(report.CalculatedUsd);
        var backfill = await usage.RecalculateMissingCostsAsync(restarted.GetRequiredService<IOpenAiUsageCostCalculator>(), default);
        Assert.Equal(new AiCostRecalculationResult(0, 0), backfill);
        Assert.Equal(0.02m, await restarted.GetRequiredService<IAssistantStore>().DailySpendAsync(stale.ReservationDay!.Value, default));
    }

    [Fact]
    public async Task Mixed_request_finalizes_independent_attempts_and_parent_uses_canonical_total()
    {
        using var services = Services();
        var store = services.GetRequiredService<IAssistantStore>();
        await store.SaveSettingsAsync(new AssistantOptions { Enabled = true, RagEnabled = false,
            GeneralKnowledgeFallback = true }, default);
        var result = await services.GetRequiredService<AssistantOrchestrator>()
            .QueryAsync(new("Поясни похідні та створи вправи"), "actor", default);
        var correlation = result.RequestId.ToString();
        await using var db = Context();
        var entries = await db.AiUsageRecords.Where(x => x.RequestId == correlation).ToListAsync();
        Assert.Equal(3, entries.Count);
        Assert.Equal(3, entries.Select(x => x.AttemptNumber).Distinct().Count());
        Assert.Contains(entries, x => x.Operation == "TutorAgent");
        Assert.Contains(entries, x => x.Operation == "ExerciseAgent");
        Assert.All(entries, x => Assert.Equal(AiRequestStatus.Succeeded, x.Status));
        Assert.Equal(entries.Sum(x => x.EstimatedCostUsd), (await store.RequestAsync(result.RequestId, default))!.CostUsd);
    }

    [Fact]
    public async Task Retrieval_filters_grade_topic_material_and_excludes_low_relevance_or_pending_chunks()
    {
        var a = Material(10); var b = Material(5); var general = Material(null); var irrelevant = Material(10); var stale = Material(10);
        await using (var db = Context())
        {
            db.AddRange(a,b,general,irrelevant,stale);
            foreach (var d in new[] { a,b,general,irrelevant,stale })
            {
                db.Add(new RagIndexState { MaterialId = d.Id, Status = d == stale ? "Pending" : "Indexed" });
                db.Add(new RagChunk { MaterialId = d.Id, Content = d.Title, EmbeddingModel = "embed", Embedding = d == irrelevant ? [0,1] : d == general ? [1,1] : [1,0] });
            }
            await db.SaveChangesAsync();
        }
        await using var searchDb = Context(); var search = new MathArchive.Infrastructure.Assistant.RagSearchService(searchDb);
        var hits = await search.SearchAsync([1,0], "embed", new("query", 10, "Похідна"), 10, 0.5, default);
        Assert.Equal(2, hits.Count); Assert.Contains(hits, x => x.Source.MaterialId == a.Id); Assert.Contains(hits, x => x.Source.Grade is null);
        Assert.Single(await search.SearchAsync([1,0], "embed", new("query", 10, "Похідна", a.Id), 10, 0.5, default));
        Assert.Empty(await search.SearchAsync([1,0], "another-model", new("query"), 10, 0.5, default));
        using var admin = await fixture.CreateAuthorizedClientAsync();
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync($"/api/admin/documents/{a.Id}/activation", new { isActive = false })).StatusCode);
        var remaining = Assert.Single(await search.SearchAsync([1,0], "embed", new("query", 10, "Похідна"), 1, 0.5, default));
        Assert.Equal(general.Id, remaining.Source.MaterialId);
        Assert.Empty(await search.SearchAsync([1,0], "embed", new("query", MaterialId: a.Id), 1, 0.5, default));
        Assert.Equal(5, await searchDb.Set<RagChunk>().CountAsync());
    }
    [Fact]
    public async Task Incremental_index_reuses_embeddings_refreshes_metadata_and_deletion_cascades()
    {
        using var services = Services();
        var store = services.GetRequiredService<IAssistantStore>(); await store.SaveSettingsAsync(new() { Enabled = true }, default);
        var d = Material(10);
        await using (var db = Context()) { db.Add(d); db.Add(new RagIndexState { MaterialId = d.Id, ApprovedText = "Похідна x² дорівнює 2x." }); await db.SaveChangesAsync(); }
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().IndexAsync(d.Id, false, default);
        var fake = (AssistantTests.FakeProvider)services.GetRequiredService<IEmbeddingService>(); var calls = fake.EmbeddingCalls;
        Assert.Equal(1, calls);

        using var admin = await fixture.CreateAuthorizedClientAsync();
        await store.SaveSettingsAsync(new() { Enabled = true }, default);
        var activation = $"/api/admin/documents/{d.Id}/activation";
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive = false })).StatusCode);
        await using (var db = Context())
        {
            Assert.Equal("Indexed", (await db.Set<RagIndexState>().SingleAsync()).Status);
            Assert.Single(await db.Set<RagChunk>().ToArrayAsync());
        }
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive = true })).StatusCode);
        await using (var db = Context())
        {
            var search = new MathArchive.Infrastructure.Assistant.RagSearchService(db);
            Assert.Single(await search.SearchAsync([1,0], "text-embedding-3-small", new("query"), 1, 0.5, default));
        }
        Assert.Equal(calls, fake.EmbeddingCalls);
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().IndexAsync(d.Id, true, default);
                Assert.Equal(calls, fake.EmbeddingCalls);
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().ReindexAsync(RagExtractionMode.NativeOnly, default);
        await using (var db = Context()) Assert.NotNull((await db.Set<AssistantSetting>().SingleAsync()).LastFullReindex);
        Assert.Equal(calls, fake.EmbeddingCalls);
        await using (var db = Context())
        {
            var repo = new DocumentRepository(db); var tracked = (await repo.GetByIdAsync(d.Id, true, default))!;
            tracked.UpdateMetadata("Нова похідна", tracked.Description, 11, tracked.Topic, tracked.DocumentType, DateTimeOffset.UtcNow);
            await repo.SaveChangesAsync(default);
            Assert.Equal("Pending", (await db.Set<RagIndexState>().FindAsync(d.Id))!.Status);
        }
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().IndexAsync(d.Id, false, default);
        Assert.Equal(calls + 1, fake.EmbeddingCalls);
        await using (var db = Context())
        {
            Assert.Contains("Нова похідна", (await db.Set<RagChunk>().SingleAsync()).Content);
            var doc = await db.Documents.SingleAsync(); db.Remove(doc); await db.SaveChangesAsync();
            Assert.Empty(await db.Set<RagChunk>().ToArrayAsync()); Assert.Empty(await db.Set<RagIndexState>().ToArrayAsync());
        }
    }
    [Fact]
    public async Task Restoration_queues_missing_and_outdated_indexes()
    {
        using var services = Services();
        var store = services.GetRequiredService<IAssistantStore>();
        var settings = new AssistantOptions { Enabled = true, RagEnabled = true };
        await store.SaveSettingsAsync(settings, default);
        var document = Material(10);
        await using (var db = Context())
        {
            db.Add(document);
            await db.SaveChangesAsync();
        }

        using var admin = await fixture.CreateAuthorizedClientAsync();
        var activation = $"/api/admin/documents/{document.Id}/activation";
        async Task SetActive(bool isActive) =>
            Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive })).StatusCode);

        await SetActive(false);
        await SetActive(true);

        await using (var db = Context())
        {
            var state = await db.Set<RagIndexState>().SingleAsync();
            Assert.Equal("Pending", state.Status);
            state.ApprovedText = "Похідна x² дорівнює 2x.";
            await db.SaveChangesAsync();
        }
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().IndexAsync(document.Id, false, default);

        await SetActive(false);
        settings.EmbeddingModel = "test";
        await store.SaveSettingsAsync(settings, default);
        await SetActive(true);
        await using (var db = Context())
        {
            Assert.Equal("Pending", (await db.Set<RagIndexState>().SingleAsync()).Status);
            Assert.Equal("text-embedding-3-small", (await db.Set<RagChunk>().SingleAsync()).EmbeddingModel);
        }
        using (var scope = services.CreateScope()) await scope.ServiceProvider.GetRequiredService<IRagIndexer>().IndexAsync(document.Id, false, default);
        await using (var db = Context())
        {
            Assert.Equal("Indexed", (await db.Set<RagIndexState>().SingleAsync()).Status);
            Assert.Equal("test", (await db.Set<RagChunk>().SingleAsync()).EmbeddingModel);
        }
    }

    [Fact]
    public async Task Statistics_uses_exclusive_end_date_and_aggregates_agents_and_costs()
    {
        using var services = Services(); var store = services.GetRequiredService<IAssistantStore>();
        var start = new DateTimeOffset(2026,10,3,0,0,0,TimeSpan.Zero); var end = start.AddDays(1);
        var executions = JsonSerializer.Serialize(new[] { new AgentExecution("TutorAgent", start, 100, true, "test", 100, 50, 0.000035m), new AgentExecution("SearchAgent", start, 20, true, "", 0,0,0) });
        await store.SaveRequestAsync(new() { CreatedAt = start, Query = "q", ActorHash = "actor", Status = "Succeeded", InputTokens = 100, OutputTokens = 50, CostUsd = 0.000035m, DurationMs = 120, ExecutionsJson = executions }, default);
        await store.SaveRequestAsync(new() { CreatedAt = end, Query = "excluded", Status = "Failed", CostUsd = 99 }, default);
        var stats = await store.StatisticsAsync(start, end, default);
        Assert.Equal(1, stats.Requests); Assert.Equal(1, stats.LlmCalls); Assert.Equal(1, stats.RagSearches); Assert.Equal(0.000035m, stats.CostUsd);
        Assert.Equal(100, stats.InputTokens); Assert.Equal(50, stats.OutputTokens); Assert.Equal(2, stats.Agents.Count); Assert.Equal(1, stats.PeakConcurrency); Assert.Single(stats.Intents!);
        Assert.Equal(new AssistantDailyBucket("2026-10-03", 1, 0.000035m), Assert.Single(stats.DaysUtc!));
    }
}
