using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MathArchive.Application;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using MathArchive.Domain.AiUsage;
using MathArchive.Domain.Assistant;
using MathArchive.Infrastructure;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class AiReconciliationIntegrationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    private const string Path = "/api/admin/ai-usage/reconciliation";
    private static readonly DateOnly Day = new(2026, 7, 1);
    private static readonly AiReconciliationQuery Query = new(Day, Day.AddDays(1), "org-example", "proj-example");
    private static readonly AiReconciliationOptions Options = new()
    {
        Organization = Query.Organization, Project = Query.Project, From = Day, ToExclusive = Day.AddDays(2)
    };
    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Concurrent_identical_imports_publish_one_report_and_overlaps_are_never_added()
    {
        using var provider = Services();
        await using var first = provider.CreateAsyncScope();
        await using var second = provider.CreateAsyncScope();
        var a = first.ServiceProvider.GetRequiredService<IAiReconciliationStore>();
        var b = second.ServiceProvider.GetRequiredService<IAiReconciliationStore>();
        var parsed = Parse(Day, Day.AddDays(2), .15m);
        var confirmation = Confirm(parsed.Preview);
        var imports = await Task.WhenAll(a.ImportAsync(parsed, confirmation, "admin-a", default),
            b.ImportAsync(parsed, confirmation, "admin-b", default));
        Assert.Single(imports, x => x.State == AiImportState.Duplicate);
        Assert.All(imports, item => Assert.Equal(imports[0].ReportId, item.ReportId));
        Assert.Single(await a.ReportsAsync(new(null, null, null, null, null, null, null, null), default));

        var overlap = Parse(Day.AddDays(1), Day.AddDays(3), .5m);
        Assert.Equal(AiImportState.Overlap, (await a.PreviewAsync(overlap, default)).State);
        var fault = await Assert.ThrowsAsync<AssistantException>(() => a.ImportAsync(overlap, Confirm(overlap.Preview), "admin", default));
        Assert.Equal(409, fault.Status);
        var result = await a.RunAsync(Query with { ToExclusive = Day.AddDays(2) }, Options, "admin", default);
        Assert.Equal(.30m, Assert.Single(result.Result.External).Amount);
        Assert.Equal(2, result.Result.CoveredDays);
        Assert.Equal(AiComparisonStatus.IncompleteCoverage, result.Result.Status);
        Assert.Contains("NoLocalOperations", result.Result.Signals);
        var unknown = await a.RunAsync(Query with { Project = "another-project" }, Options, "admin", default);
        Assert.Equal(AiComparisonStatus.NotComparable, unknown.Result.Status);
        Assert.Null(unknown.Result.Local);
    }

    [Fact]
    public async Task Failed_revision_rolls_back_and_successful_revision_keeps_immutable_original_evidence()
    {
        using var provider = Services();
        await using var first = provider.CreateAsyncScope();
        var store = first.ServiceProvider.GetRequiredService<IAiReconciliationStore>();
        var initial = Parse(Day, Day.AddDays(1), .15m);
        var imported = await store.ImportAsync(initial, Confirm(initial.Preview), "admin", default);
        var original = imported.ReportId!.Value;
        var revision = Parse(Day, Day.AddDays(1), .23m, reference: "reject-fixture");
        var preview = await store.PreviewAsync(revision, default);
        Assert.Equal(AiImportState.Revision, preview.State);
        Assert.Equal(original, preview.CurrentRevisionId);

        await using var db = Db();
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE ai_billing_imports ADD CONSTRAINT test_reject_revision
            CHECK (("SummaryJson"->>'sourceReference') <> 'reject-fixture')
            """);
        try
        {
            await Assert.ThrowsAsync<DbUpdateException>(() => store.ImportAsync(revision, Confirm(preview), "admin", default));
            Assert.True((await store.EvidenceAsync(original, default))!.Import.Active);
            Assert.Single(await store.ReportsAsync(new(null, null, null, null, null, null, null, null), default));
        }
        finally
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE ai_billing_imports DROP CONSTRAINT test_reject_revision");
        }

        await using var retry = provider.CreateAsyncScope();
        var other = retry.ServiceProvider.GetRequiredService<IAiReconciliationStore>();
        var changed = await other.ImportAsync(revision, Confirm(preview), "admin", default);
        var old = (await other.EvidenceAsync(original, default))!;
        Assert.False(old.Import.Active);
        Assert.Equal(.15m, Assert.Single(old.Rows).Amount);
        var current = (await other.EvidenceAsync(changed.ReportId!.Value, default))!;
        Assert.Equal(original, current.Import.Supersedes);
        Assert.Equal(.23m, Assert.Single(current.Rows).Amount);
        Assert.True(current.Import.Active);
        Assert.Equal(AiImportState.Duplicate, (await other.ImportAsync(initial, Confirm(initial.Preview), "admin", default)).State);
        Assert.False((await other.EvidenceAsync(original, default))!.Import.Active);
    }

    [Fact]
    public async Task Comparison_respects_scope_and_utc_dispatch_and_keeps_ledger_and_budget_immutable_through_review()
    {
        using var provider = Services();
        await using var scope = provider.CreateAsyncScope();
        var store = scope.ServiceProvider.GetRequiredService<IAiReconciliationStore>();
        var ledger = scope.ServiceProvider.GetRequiredService<IAiAttemptRepository>();
        var time = new DateTimeOffset(Day.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        var priced = await RecordAsync(ledger, time.AddMinutes(-1), time, .12m);
        await RecordAsync(ledger, time.AddDays(1), time.AddDays(1), .5m);
        var before = await LedgerSnapshot();
        var noReport = await store.RunAsync(Query, Options, "admin", default);
        Assert.Equal(AiComparisonStatus.AwaitingProviderData, noReport.Result.Status);
        var parsed = Parse(Day, Day.AddDays(1), .15m);
        await store.ImportAsync(parsed, Confirm(parsed.Preview), "admin", default);
        var run = await store.RunAsync(Query with { Model = "model", Operation = "TutorAgent" }, Options, "admin", default);
        Assert.Equal(AiComparisonStatus.DiscrepancyDetected, run.Result.Status);
        Assert.Equal(.12m, run.Result.Local!.KnownUsd);
        Assert.Equal(.03m, run.Result.SignedDifferenceUsd);
        Assert.Equal(1, run.Result.Local.Operations);
        Assert.Equal(100m, run.Result.CoveragePercent);
        var review = await store.ReviewAsync(run.Id, new(null, AiReviewState.Reviewed, AiDiscrepancyCause.ProviderAdjustment,
            false, "Check adjustments", null), "admin", default);
        var resolved = await store.ReviewAsync(run.Id, new(review.Id, AiReviewState.Resolved, AiDiscrepancyCause.ProviderAdjustment,
            true, "Adjustment recorded in external evidence", "synthetic-statement"), "admin", default);
        var stale = await Assert.ThrowsAsync<AssistantException>(() => store.ReviewAsync(run.Id,
            new(review.Id, AiReviewState.Unreviewed, AiDiscrepancyCause.Unexplained, false, "Stale", null), "admin", default));
        Assert.Equal(409, stale.Status);
        await store.ReviewAsync(run.Id, new(resolved.Id, AiReviewState.Unreviewed, AiDiscrepancyCause.Unexplained,
            false, "New evidence is expected", null), "admin", default);
        var detail = (await store.DetailAsync(run.Id, default))!;
        Assert.Equal(AiComparisonStatus.DiscrepancyDetected, detail.Run.Result.Status);
        Assert.Equal(AiReviewState.Unreviewed, detail.Run.ReviewState);
        Assert.Equal(new[] { AiReviewState.Unreviewed, AiReviewState.Resolved, AiReviewState.Reviewed }, detail.Reviews.Select(x => x.State));
        Assert.Equal("synthetic-statement", detail.Reviews[1].Evidence);
        Assert.All(detail.Reviews, item => Assert.Equal("admin", item.Actor));
        Assert.Equal(before, await LedgerSnapshot());

        var exact = Parse(Day, Day.AddDays(1), .12m);
        var correction = await store.PreviewAsync(exact, default);
        await store.ImportAsync(exact, Confirm(correction), "admin", default);
        var matched = await store.RunAsync(Query, Options, "admin", default);
        Assert.Equal(AiComparisonStatus.Matched, matched.Result.Status);
        Assert.Equal(.03m, (await store.DetailAsync(run.Id, default))!.Run.Result.SignedDifferenceUsd);
        Assert.Equal(before, await LedgerSnapshot());

        await RecordAsync(ledger, time.AddMinutes(1), time.AddMinutes(1), null);
        var partial = await store.RunAsync(Query, Options, "admin", default);
        Assert.Equal(AiComparisonStatus.IncompleteCoverage, partial.Result.Status);
        Assert.Equal(50m, partial.Result.CoveragePercent);
        Assert.Contains("UnresolvedLocalUsage", partial.Result.Signals);
        Assert.Null(partial.Result.SignedDifferenceUsd);
        await using var db = Db();
        Assert.Equal(.12m, (await db.AiUsageRecords.FindAsync(priced))!.EstimatedCostUsd);
    }

    [Fact]
    public async Task Admin_endpoints_require_role_and_preview_confirmation_and_export_escapes_text()
    {
        var report = Parse(Day, Day.AddDays(1), .15m);
        var id = Guid.NewGuid();
        using var anonymous = fixture.CreateClient();
        using var nonAdmin = fixture.CreateForbiddenClient();
        using var admin = await fixture.CreateAuthorizedClientAsync();
        foreach (var (client, code) in new[] { (anonymous, HttpStatusCode.Unauthorized), (nonAdmin, HttpStatusCode.Forbidden) })
        {
            using var body = Upload(report);
            Assert.Equal(code, (await client.PostAsync(Path + "/imports/preview", body)).StatusCode);
            Assert.Equal(code, (await client.PostAsJsonAsync(Path + $"/runs/{id}/reviews", new { })).StatusCode);
            Assert.Equal(code, (await client.GetAsync(Path + "/imports")).StatusCode);
        }
        using var wrongFormat = new MultipartFormDataContent();
        wrongFormat.Add(new ByteArrayContent([1, 2, 3]), "file", "unexpected.zip");
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await admin.PostAsync(Path + "/imports/preview", wrongFormat)).StatusCode);
        using var oversized = new MultipartFormDataContent();
        oversized.Add(new ByteArrayContent(new byte[AiBillingImport.MaxBytes + 1]), "file", "large.json");
        var denied = await admin.PostAsync(Path + "/imports/preview", oversized);
        Assert.True(denied.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.RequestEntityTooLarge);
        using var upload = Upload(report);
        var previewResponse = await admin.PostAsync(Path + "/imports/preview", upload);
        previewResponse.EnsureSuccessStatusCode();
        var preview = (await previewResponse.Content.ReadFromJsonAsync<AiImportPreview>(fixture.JsonOptions))!;
        Assert.Equal(AiImportState.Ready, preview.State);
        Assert.Empty((await admin.GetFromJsonAsync<AiImportedReport[]>(Path + "/imports", fixture.JsonOptions))!);
        using var changed = Upload(Parse(Day, Day.AddDays(1), .18m), preview);
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsync(Path + "/imports", changed)).StatusCode);
        using var confirmed = Upload(report, preview);
        var confirmResponse = await admin.PostAsync(Path + "/imports", confirmed);
        confirmResponse.EnsureSuccessStatusCode();
        Assert.Single((await admin.GetFromJsonAsync<AiImportedReport[]>(Path + "/imports?provider=OpenAI&page=1", fixture.JsonOptions))!);
        var runResponse = await admin.PostAsJsonAsync(Path + "/runs", Query with { Model = "=1+1" });
        runResponse.EnsureSuccessStatusCode();
        var run = (await runResponse.Content.ReadFromJsonAsync<AiReconciliationRun>(fixture.JsonOptions))!;
        Assert.Equal(AiComparisonStatus.NotComparable, run.Result.Status);
        var csv = await admin.GetStringAsync(Path + $"/runs/{run.Id}/csv");
        Assert.Contains("\"'=1+1\"", csv);
        using var review = await admin.PostAsJsonAsync(Path + $"/runs/{run.Id}/reviews",
            new { state = "Reviewed", cause = "ExternalActivity", confirmed = true, reason = "Verified scope",
                evidence = "synthetic-project-record" });
        review.EnsureSuccessStatusCode();
        var detail = (await admin.GetFromJsonAsync<AiReconciliationDetail>(Path + $"/runs/{run.Id}", fixture.JsonOptions))!;
        Assert.Equal(AiReviewState.Reviewed, detail.Run.ReviewState);
        Assert.False(string.IsNullOrWhiteSpace(Assert.Single(detail.Reviews).Actor));
    }

    private static MultipartFormDataContent Upload(AiParsedBilling parsed, AiImportPreview? confirm = null)
    {
        var content = new MultipartFormDataContent();
        content.Add(new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(parsed.Report, AiBillingImport.Json)), "file", "provider.json");
        if (confirm is not null)
        {
            content.Add(new StringContent(confirm.Checksum!), "checksum");
            content.Add(new StringContent(confirm.SourceChecksum!), "sourceChecksum");
        }
        return content;
    }

    private static AiParsedBilling Parse(DateOnly from, DateOnly to, decimal amount, string reference = "synthetic-export")
    {
        var rows = Enumerable.Range(0, to.DayNumber - from.DayNumber)
            .Select(n => new AiBillingRow(from.AddDays(n), "line", "model", "TutorAgent", amount, 100, "tokens")).ToArray();
        return AiBillingImport.Parse(JsonSerializer.SerializeToUtf8Bytes(new AiBillingReport(1, Query.Provider,
            Query.Organization, Query.Project, from, to, "USD", reference, true, rows), AiBillingImport.Json));
    }

    private static AiImportConfirmation Confirm(AiImportPreview preview) => new(preview.Checksum!, preview.SourceChecksum!, preview.CurrentRevisionId);

    private static async Task<Guid> RecordAsync(IAiAttemptRepository ledger, DateTimeOffset started, DateTimeOffset dispatched, decimal? cost)
    {
        var attempt = new AiUsageRecord(started, "TutorAgent", "model", AiRequestStatus.Prepared, 0, null, null, null,
            null, null, null, null, null);
        attempt.PrepareOpenAi(null, 1, .6m, 1m, 1m, """{"syntheticTariff":"v1"}""");
        attempt.AllocateBudget(nameof(AiBudgetScope.Assistant));
        Assert.True(await ledger.PrepareAsync(attempt, 5m, default));
        Assert.True(await ledger.MarkDispatchedAsync(attempt.Id, dispatched, default));
        if (cost.HasValue)
            Assert.True(await ledger.FinalizeAsync(attempt.Id, new(AiRequestStatus.Succeeded, dispatched.AddSeconds(1),
                50, new(100, 50, ReturnedModel: "model"), cost, null, """{"syntheticResult":"v1"}"""), default));
        return attempt.Id;
    }

    private async Task<string> LedgerSnapshot()
    {
        await using var db = Db();
        var attempts = await db.AiUsageRecords.AsNoTracking().OrderBy(x => x.Id).ToListAsync();
        var budget = await db.Set<AiDailySpend>().AsNoTracking().OrderBy(x => x.Day).ToListAsync();
        return JsonSerializer.Serialize(new { attempts, budget });
    }

    private ServiceProvider Services()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:DefaultConnection"] = fixture.ConnectionString,
        }).Build();
        return new ServiceCollection().AddLogging().AddApplication().AddInfrastructure(config, runHostedServices: false)
            .BuildServiceProvider();
    }

    private MathArchiveDbContext Db() => new(new DbContextOptionsBuilder<MathArchiveDbContext>().UseNpgsql(fixture.ConnectionString).Options);
}

