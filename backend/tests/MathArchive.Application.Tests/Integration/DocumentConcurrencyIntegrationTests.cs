using System.Data.Common;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using MathArchive.Application.Documents;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class DocumentConcurrencyIntegrationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    private const string AdminPath = "/api/admin/documents";

    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Theory]
    [InlineData(2, true)]
    [InlineData(10, true)]
    [InlineData(50, true)]
    [InlineData(2, false)]
    [InlineData(10, false)]
    [InlineData(50, false)]
    public async Task ReviewedUploadsRaceAcrossHosts(int count, bool identical)
    {
        var gate = new CommandGate(count, "pg_advisory_xact_lock(12002");
        await using var firstHost = fixture.CreateDocumentRaceFactory(gate);
        await using var secondHost = fixture.CreateDocumentRaceFactory(gate);
        using var first = firstHost.CreateClient();
        using var second = secondHost.CreateClient();
        await AuthorizeAsync(first, second);

        var responses = await Task.WhenAll(Enumerable.Range(0, count).Select(async index =>
        {
            var bytes = new byte[] { 1, 2, (byte)(identical ? 0 : index) };
            using var form = Form("Same title", bytes, $"material-{index}.pdf");
            form.Add(new StringContent(Hash(bytes)), "expectedContentHash");
            return (Response: await (index % 2 == 0 ? first : second).PostAsync(AdminPath, form), Bytes: bytes);
        }));

        var expectedCount = identical ? 1 : count;
        Assert.Equal(expectedCount, responses.Count(x => x.Response.StatusCode == HttpStatusCode.Created));
        Assert.Equal(count - expectedCount, responses.Count(x => x.Response.StatusCode == HttpStatusCode.Conflict));
        foreach (var (response, bytes) in responses)
        {
            using (response)
            {
                if (response.StatusCode == HttpStatusCode.Created)
                    await AssertDownloadAsync(first, (await ReadAsync(response)).Id, bytes);
            }
        }

        await AssertCountsAsync(expectedCount);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task UploadPolicyPreservesFilenameAndGradeRules(bool reviewed, bool differentGrades)
    {
        var gate = new CommandGate(2, reviewed ? "pg_advisory_xact_lock(12002" : "INSERT INTO documents");
        await using var host = fixture.CreateDocumentRaceFactory(gate);
        using var client = host.CreateClient();
        await AuthorizeAsync(client);
        var firstBytes = new byte[] { 1, 2, 3 };
        var secondBytes = reviewed ? new byte[] { 4, 5, 6 } : firstBytes;
        using var first = Form("First", firstBytes, "Σ.pdf");
        using var second = Form("Second", secondBytes, "ς.pdf", differentGrades ? 8 : 7);
        if (reviewed)
        {
            first.Add(new StringContent(Hash(firstBytes)), "expectedContentHash");
            second.Add(new StringContent(Hash(secondBytes)), "expectedContentHash");
        }

        var responses = await Task.WhenAll(client.PostAsync(AdminPath, first), client.PostAsync(AdminPath, second));
        var expectedCount = reviewed && !differentGrades ? 1 : 2;
        Assert.Equal(expectedCount, responses.Count(x => x.StatusCode == HttpStatusCode.Created));
        Assert.Equal(2 - expectedCount, responses.Count(x => x.StatusCode == HttpStatusCode.Conflict));
        foreach (var (response, bytes) in responses.Zip(new[] { firstBytes, secondBytes }))
        {
            using (response)
            {
                if (response.StatusCode == HttpStatusCode.Created)
                    await AssertDownloadAsync(client, (await ReadAsync(response)).Id, bytes);
            }
        }
        await AssertCountsAsync(expectedCount);
    }

    [Fact]
    public async Task OrphanCleanupCannotLeaveAnUploadWithABrokenReference()
    {
        var gate = new CommandGate(2, "pg_advisory_xact_lock(12001");
        await using var host = fixture.CreateDocumentRaceFactory(gate);
        using var client = host.CreateClient();
        await AuthorizeAsync(client);
        var bytes = new byte[] { 1, 2, 3 };
        using var form = Form("Audit race", bytes);
        var upload = client.PostAsync(AdminPath, form);

        await gate.FirstArrival.Task.WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Single(Directory.EnumerateFiles(fixture.StorageRoot));
        using var cleanup = await client.PostAsJsonAsync("/api/admin/storage/cleanup-orphans",
            new { confirmation = "DELETE ORPHANS" });
        using var result = await upload;
        Assert.Equal(HttpStatusCode.OK, cleanup.StatusCode);

        if (result.StatusCode == HttpStatusCode.Created)
        {
            await AssertCountsAsync(1);
            await AssertDownloadAsync(client, (await ReadAsync(result)).Id, bytes);
        }
        else
        {
            Assert.Equal(HttpStatusCode.InternalServerError, result.StatusCode);
            await AssertCountsAsync(0);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SameUploadIdCannotCommitTwiceAcrossHosts(bool reviewed)
    {
        var gate = new CommandGate(2, reviewed ? "pg_advisory_xact_lock(12002" : "INSERT INTO documents");
        await using var firstHost = fixture.CreateDocumentRaceFactory(gate);
        await using var secondHost = fixture.CreateDocumentRaceFactory(gate);
        using var first = firstHost.CreateClient();
        using var second = secondHost.CreateClient();
        await AuthorizeAsync(first, second);
        var bytes = new byte[] { 4, 5, 6 };
        var uploadId = Guid.NewGuid();

        MultipartFormDataContent RetryForm()
        {
            var form = Form("Safe retry", bytes);
            form.Add(new StringContent(uploadId.ToString()), "uploadId");
            if (reviewed)
                form.Add(new StringContent(Hash(bytes)), "expectedContentHash");
            return form;
        }

        using var firstForm = RetryForm();
        using var secondForm = RetryForm();
        var responses = await Task.WhenAll(first.PostAsync(AdminPath, firstForm), second.PostAsync(AdminPath, secondForm));
        using var created = Assert.Single(responses, x => x.StatusCode == HttpStatusCode.Created);
        using var conflict = Assert.Single(responses, x => x.StatusCode == HttpStatusCode.Conflict);
        Assert.Equal(uploadId, (await ReadAsync(created)).Id);
        using var retryForm = RetryForm();
        using var retry = await second.PostAsync(AdminPath, retryForm);
        Assert.Equal(HttpStatusCode.Conflict, retry.StatusCode);
        await AssertCountsAsync(1);
        await AssertDownloadAsync(first, uploadId, bytes);
    }

    [Theory]
    [InlineData("metadata")]
    [InlineData("replacement")]
    [InlineData("delete")]
    public async Task CompetingWritersUseTheSameOriginalVersion(string race)
    {
        var gate = new CommandGate(2, "UPDATE documents", "DELETE FROM documents");
        await using var firstHost = fixture.CreateDocumentRaceFactory(gate);
        await using var secondHost = fixture.CreateDocumentRaceFactory(gate);
        using var first = firstHost.CreateClient();
        using var second = secondHost.CreateClient();
        await AuthorizeAsync(first, second);

        var original = new byte[] { 1, 2, 3 };
        var firstBytes = new byte[] { 4, 5, 6 };
        var secondBytes = new byte[] { 7, 8, 9 };
        using var upload = Form("Original", original);
        using var created = await first.PostAsync(AdminPath, upload);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var document = await ReadAsync(created);
        var path = $"{AdminPath}/{document.Id}";
        using var update = Form("First edit", race == "metadata" ? null : firstBytes);
        using var other = Form("Second edit", race == "metadata" ? null : secondBytes);
        foreach (var form in new[] { update, other })
            form.Add(new StringContent(document.UpdatedAt.ToString("O", CultureInfo.InvariantCulture)), "expectedUpdatedAt");

        var responses = await Task.WhenAll(first.PutAsync(path, update),
            race == "delete" ? second.DeleteAsync(path) : second.PutAsync(path, other));
        using var firstResult = responses[0];
        using var secondResult = responses[1];
        Assert.Single(responses, x => x.StatusCode == HttpStatusCode.Conflict);

        if (secondResult.StatusCode == HttpStatusCode.NoContent)
        {
            await AssertCountsAsync(0);
            using var missing = await first.GetAsync($"/api/documents/{document.Id}/download");
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
            return;
        }

        using var stale = Form("Late stale edit", null);
        stale.Add(new StringContent(document.UpdatedAt.ToString("O", CultureInfo.InvariantCulture)), "expectedUpdatedAt");
        using var staleResponse = await first.PutAsync(path, stale);
        Assert.Equal(HttpStatusCode.Conflict, staleResponse.StatusCode);

        var winner = Assert.Single(responses, x => x.StatusCode == HttpStatusCode.OK);
        Assert.Equal(winner == firstResult ? "First edit" : "Second edit", (await ReadAsync(winner)).Title);
        await AssertCountsAsync(1);
        await AssertDownloadAsync(first, document.Id, race == "metadata" ? original : winner == firstResult ? firstBytes : secondBytes);
    }

    [Fact]
    public async Task ConcurrentDownloadsCountEachOpenedFile()
    {
        const int downloads = 10;
        var gate = new CommandGate(downloads, "UPDATE documents");
        await using var host = fixture.CreateDocumentRaceFactory(gate);
        using var client = host.CreateClient();
        await AuthorizeAsync(client);
        var bytes = new byte[] { 1, 2, 3 };
        using var upload = Form("Concurrent downloads", bytes);
        using var created = await client.PostAsync(AdminPath, upload);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = (await ReadAsync(created)).Id;
        var responses = await Task.WhenAll(Enumerable.Range(0, downloads)
            .Select(_ => client.GetAsync($"/api/documents/{id}/download")));
        foreach (var response in responses)
        {
            using (response)
            {
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                Assert.Equal(bytes, await response.Content.ReadAsByteArrayAsync());
            }
        }
        Assert.Equal(downloads, (await fixture.FindDocumentAsync(id))!.DownloadCount);
        await AssertCountsAsync(1);
    }

    [Fact]
    public async Task LostCommitAcknowledgementRetainsFileAndRetryConflicts()
    {
        await using var host = fixture.CreateDocumentRaceFactory(new LoseFirstCommitAcknowledgement());
        using var client = host.CreateClient();
        await AuthorizeAsync(client);
        var bytes = new byte[] { 1, 2, 3 };
        var id = Guid.NewGuid();
        using var original = Form("Committed upload", bytes);
        original.Add(new StringContent(id.ToString()), "uploadId");
        using var response = await client.PostAsync(AdminPath, original);
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        await AssertCountsAsync(1);

        using var retry = Form("Committed upload", bytes);
        retry.Add(new StringContent(id.ToString()), "uploadId");
        using var retryResponse = await client.PostAsync(AdminPath, retry);
        Assert.Equal(HttpStatusCode.Conflict, retryResponse.StatusCode);
        await AssertCountsAsync(1);
        await AssertDownloadAsync(client, id, bytes);
    }

    [Fact]
    public async Task CancellationAfterFileSaveRollsBackAndCleansUp()
    {
        var gate = new CommandGate(2, "INSERT INTO documents");
        await using var host = fixture.CreateDocumentRaceFactory(gate);
        using var client = host.CreateClient();
        await AuthorizeAsync(client);
        using var form = Form("Cancelled upload", [1, 2, 3]);
        using var source = new CancellationTokenSource();
        var fileRemoved = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var watcher = new FileSystemWatcher(fixture.StorageRoot) { NotifyFilter = NotifyFilters.FileName };
        watcher.Deleted += (_, _) => fileRemoved.TrySetResult();
        watcher.EnableRaisingEvents = true;
        var request = client.PostAsync(AdminPath, form, source.Token);

        await gate.FirstArrival.Task.WaitAsync(TimeSpan.FromSeconds(20));
        Assert.Single(Directory.EnumerateFiles(fixture.StorageRoot));
        source.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await request);
        // TestServer may cancel the client task before the server finishes compensation.
        await fileRemoved.Task.WaitAsync(TimeSpan.FromSeconds(20));
        await AssertCountsAsync(0);
    }

    private async Task AuthorizeAsync(params HttpClient[] clients)
    {
        using var authorized = await fixture.CreateAuthorizedClientAsync();
        foreach (var client in clients)
            client.DefaultRequestHeaders.Authorization = authorized.DefaultRequestHeaders.Authorization;
    }

    private async Task AssertCountsAsync(int count)
    {
        Assert.Equal(count, await fixture.CountDocumentsAsync());
        Assert.Equal(count, Directory.EnumerateFiles(fixture.StorageRoot).Count());
    }

    private async Task AssertDownloadAsync(HttpClient client, Guid id, byte[] bytes)
    {
        var stored = await fixture.FindDocumentAsync(id);
        Assert.NotNull(stored);
        Assert.Equal(Hash(bytes), stored.ContentHash);
        Assert.Equal(bytes, await File.ReadAllBytesAsync(Path.Combine(fixture.StorageRoot, stored.StoredFileName)));
        using var download = await client.GetAsync($"/api/documents/{id}/download");
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal(bytes, await download.Content.ReadAsByteArrayAsync());
    }

    private async Task<DocumentDto> ReadAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<DocumentDto>(fixture.JsonOptions))!;

    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));

    private static MultipartFormDataContent Form(string title, byte[]? bytes, string fileName = "material.pdf", int grade = 7)
    {
        var form = new MultipartFormDataContent
        {
            { new StringContent(title), "title" },
            { new StringContent("Formula"), "documentType" },
            { new StringContent("Concurrency"), "topic" },
            { new StringContent(grade.ToString(CultureInfo.InvariantCulture)), "grade" }
        };
        if (bytes is not null)
        {
            var content = new ByteArrayContent(bytes);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
            form.Add(content, "file", fileName);
        }

        return form;
    }

    private sealed class LoseFirstCommitAcknowledgement : DbTransactionInterceptor
    {
        private int commits;

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref commits) == 1)
                throw new IOException("Simulated loss of the commit acknowledgement.");
            return Task.CompletedTask;
        }
    }

    private sealed class CommandGate(int count, params string[] match) : DbCommandInterceptor
    {
        private int arrivals;
        private readonly TaskCompletionSource released = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource FirstArrival { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        private async Task WaitAsync(DbCommand command, CancellationToken ct)
        {
            if (!match.Any(text => command.CommandText.Contains(text, StringComparison.Ordinal)))
                return;

            var arrived = Interlocked.Increment(ref arrivals);
            FirstArrival.TrySetResult();
            if (arrived == count)
                released.TrySetResult();
            await released.Task.WaitAsync(TimeSpan.FromSeconds(45), ct);
        }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            await WaitAsync(command, cancellationToken);
            return result;
        }

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            await WaitAsync(command, cancellationToken);
            return result;
        }
    }
}
