using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using MathArchive.Api;
using MathArchive.Application.StorageAudit;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging;
using Xunit.Abstractions;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class CreateDiagnosticsTests(ApiIntegrationFixture fixture, ITestOutputHelper output)
{
    private const string Path = "/api/admin/documents";
    private const string Header = "X-Create-Checkpoint";


    private static MultipartFormDataContent Form(Guid id)
    {
        // One black pixel encoded as a JPEG.
        var file = new ByteArrayContent(Convert.FromBase64String("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q=="));
        file.Headers.ContentType = new("image/jpeg");
        return new()
        {
            { new StringContent(id.ToString()), "UploadId" },
            { new StringContent("PrivateTitle"), "Title" },
            { new StringContent("Formula"), "DocumentType" },
            { new StringContent("Geometry"), "Topic" },
            { file, "File", "private-name.jpg" }
        };
    }

    [Theory]
    [InlineData("Development", false, "invalid", 100, 201)]
    [InlineData("Production", true, "invalid", 100, 201)]
    [InlineData("Development", true, null, 100, 201)]
    [InlineData("Development", true, "invalid", 100, 400)]
    [InlineData("Development", true, "0", 100, 400)]
    [InlineData("Development", true, "BeforeResponse", 5001, 400)]
    [InlineData("Development", true, "BeforeResponse", 0, 400)]
    public async Task Activation(string environment, bool enabled, string? checkpoint, int duration, int status)
    {
        using var auth = await fixture.CreateAuthorizedClientAsync();
        using var host = fixture.CreateDiagnosticFactory().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment(environment);
            if (enabled) builder.UseSetting("CreateDiagnostics:Enabled", "true");
            builder.UseSetting("CreateDiagnostics:PauseMs", duration.ToString());
        });
        using var client = host.CreateClient();
        await fixture.ResetAsync(); // Remove development seed data from the disposable database and disk.
        if (checkpoint != null) client.DefaultRequestHeaders.Add(Header, checkpoint);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsync(Path, Form(Guid.NewGuid()))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/admin/storage/audit")).StatusCode);
        client.DefaultRequestHeaders.Authorization = auth.DefaultRequestHeaders.Authorization;
        Assert.Equal(status, (int)(await client.PostAsync(Path, Form(Guid.NewGuid()))).StatusCode);
        Assert.Equal(status == 201 ? 1 : 0, await fixture.CountDocumentsAsync());
    }

    [Theory]
    [InlineData("BeforeFileStorage", false)]
    [InlineData("AfterFileStorage", false)]
    [InlineData("BeforeDatabasePersistence", false)]
    [InlineData("AfterDatabasePersistence", false)]
    [InlineData("BeforeTransactionCommit", false)]
    [InlineData("AfterTransactionCommit", true)]
    [InlineData("BeforeResponse", true)]
    [InlineData("BeforeResponse", true, false)]
    public async Task Baseline(string checkpoint, bool committed, bool cancel = true)
    {
        var log = new Capture();
        using var auth = await fixture.CreateAuthorizedClientAsync();
        using var host = fixture.CreateDiagnosticFactory().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("CreateDiagnostics:Enabled", "true");
            builder.UseSetting("CreateDiagnostics:PauseMs", "500");
            builder.ConfigureLogging(logging => logging.AddProvider(log).AddFilter(typeof(CreateDiagnostics).FullName, LogLevel.Information));
        });
        using var client = host.CreateClient();
        await fixture.ResetAsync(); // Remove development seed data from the disposable database and disk.
        client.DefaultRequestHeaders.Authorization = auth.DefaultRequestHeaders.Authorization;
        client.DefaultRequestHeaders.Add(Header, checkpoint);
        var id = Guid.NewGuid();
        using var source = new CancellationTokenSource();
        var request = client.PostAsync(Path, Form(id), source.Token);
        try
        {
            await log.Paused.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (cancel)
            {
                output.WriteLine($"Cancel {DateTimeOffset.UtcNow:O}");
                source.Cancel();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);
            }
            else Assert.Equal(HttpStatusCode.Created, (await request).StatusCode);
            await log.Done.Task.WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            foreach (var line in log.Events) output.WriteLine(line);
        }
        var events = string.Join(" ", log.Events);
        Assert.DoesNotContain("PrivateTitle", events);
        Assert.DoesNotContain("private-name", events);
        Assert.DoesNotContain(client.DefaultRequestHeaders.Authorization!.Parameter!, events);
        Assert.Contains("PauseFinished", events);
        Assert.Equal(cancel, events.Contains("RequestAborted"));
        Assert.Equal(committed, events.Contains("CommitCompleted"));
        if (cancel)
        {
            Assert.True(events.IndexOf("RequestAborted", StringComparison.Ordinal) <
                        events.IndexOf("PauseFinished", StringComparison.Ordinal));
            if (!committed)
            {
                Assert.Contains("OperationCanceledException", events);
                Assert.Contains("CleanupCompleted", events);
            }
        }
        Assert.Equal(committed, await fixture.FindDocumentAsync(id) != null);
        var report = await auth.GetFromJsonAsync<StorageAuditReport>("/api/admin/storage/audit");
        Assert.True(report!.IsHealthy);
        Assert.Equal(committed ? 1 : 0, report.StoredFileCount);
        Assert.Equal(committed ? 631 : 0, report.StoredBytes);
        Assert.Equal(committed ? 1 : 0, Directory.GetFiles(fixture.StorageRoot).Length);
    }

    private sealed class Capture : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Events { get; } = new();
        public TaskCompletionSource Paused { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Done { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public ILogger CreateLogger(string categoryName) => categoryName == typeof(CreateDiagnostics).FullName
            ? this : Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Dispose() { }
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? error, Func<TState, Exception?, string> format)
        {
            var line = format(state, error);
            Events.Enqueue(line);
            if (line.Contains(" PauseStarted ")) Paused.TrySetResult();
            if (line.Contains(" RequestFinished ")) Done.TrySetResult();
        }
    }
}
