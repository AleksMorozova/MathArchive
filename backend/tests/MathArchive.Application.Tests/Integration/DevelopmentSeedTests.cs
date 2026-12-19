using System.Net.Http.Json;
using System.Security.Cryptography;
using MathArchive.Application.StorageAudit;
using MathArchive.Infrastructure.Persistence;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class DevelopmentSeedTests(ApiIntegrationFixture fixture)
{
    [Fact]
    public async Task FreshAndReconciledSeedsMatchDiskAndRemainStable()
    {
        await fixture.ResetAsync();
        using var admin = await fixture.CreateAuthorizedClientAsync();
        var originalIds = new List<Guid>();
        for (var run = 0; run < 3; run++)
        {
            using var host = fixture.CreateDiagnosticFactory().WithWebHostBuilder(builder =>
            {
                builder.UseEnvironment("Development");
                builder.UseSetting("CreateDiagnostics:Enabled", "true");
                builder.UseSetting("DevelopmentSeed:ReconcileMetadata", "true");
            });
            using var client = host.CreateClient();
            client.DefaultRequestHeaders.Authorization = admin.DefaultRequestHeaders.Authorization;
            var report = await client.GetFromJsonAsync<StorageAuditReport>("/api/admin/storage/audit");
            Assert.True(report!.IsHealthy);
            Assert.Equal(5, report.ReferencedFileCount);
            Assert.Equal(5, report.StoredFileCount);
            Assert.Empty(report.MissingFiles);
            Assert.Empty(report.OrphanedFiles);
            Assert.Empty(report.SizeMismatches);

            await using var scope = host.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
            var documents = await db.Documents.OrderBy(d => d.StoredFileName).ToListAsync();
            if (run == 0) originalIds.AddRange(documents.Select(d => d.Id));
            Assert.Equal(originalIds, documents.Select(d => d.Id));
            foreach (var document in documents)
            {
                var bytes = await File.ReadAllBytesAsync(Path.Combine(fixture.StorageRoot, document.StoredFileName));
                Assert.Equal(bytes.LongLength, document.FileSize);
                Assert.Equal(Convert.ToHexString(SHA256.HashData(bytes)), document.ContentHash);
            }

            // Simulate the previous seeder, then restart twice without clearing storage.
            if (run == 0)
                await db.Documents.ExecuteUpdateAsync(setters => setters
                    .SetProperty(d => d.FileSize, 256L).SetProperty(d => d.ContentHash, (string?)null));
        }
    }

    [Fact]
    public async Task ReconciliationSkipsChangedContentMissingFilesAndUnrelatedDocuments()
    {
        await fixture.ResetAsync();
        using var host = fixture.CreateDiagnosticFactory().WithWebHostBuilder(builder =>
            builder.UseEnvironment("Development"));
        await using var scope = host.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<MathArchiveDbContext>();
        var documents = await db.Documents.OrderBy(d => d.StoredFileName).ToArrayAsync();
        var path = Path.Combine(fixture.StorageRoot, documents[0].StoredFileName);
        var altered = await File.ReadAllBytesAsync(path);
        altered[0] ^= 1;
        await File.WriteAllBytesAsync(path, altered);
        File.Delete(Path.Combine(fixture.StorageRoot, documents[1].StoredFileName));
        await db.Documents.ExecuteUpdateAsync(setters => setters
            .SetProperty(d => d.FileSize, 256L).SetProperty(d => d.ContentHash, (string?)null));
        await db.Documents.Where(d => d.Id == documents[2].Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(d => d.Title, "Edited by admin"));
        await db.Documents.Where(d => d.Id == documents[3].Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(d => d.StoredFileName, "seed-other.pdf"));

        using var restart = fixture.CreateDiagnosticFactory().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("DevelopmentSeed:ReconcileMetadata", "true");
        });
        using var client = restart.CreateClient();
        var rows = await db.Documents.AsNoTracking().ToDictionaryAsync(d => d.Id);
        Assert.All(documents.Take(4), d =>
        {
            Assert.Equal(256, rows[d.Id].FileSize);
            Assert.Null(rows[d.Id].ContentHash);
        });
        Assert.NotNull(rows[documents[4].Id].ContentHash);
        Assert.Equal(altered, await File.ReadAllBytesAsync(path));
        Assert.False(File.Exists(Path.Combine(fixture.StorageRoot, documents[1].StoredFileName)));
    }
}
