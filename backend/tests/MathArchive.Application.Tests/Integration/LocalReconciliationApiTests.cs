using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using MathArchive.Application.Documents;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class LocalReconciliationApiTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    private const string Route = "/api/admin/storage/reconciliation";
    private static readonly byte[] Original = [1, 2, 3];
    private static readonly byte[] Different = [9, 8, 7, 6];

    public Task InitializeAsync() => fixture.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Compare_prefers_content_and_returns_duplicates_and_cross_grade_candidates()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var gradeSeven = await Upload(client, "original.pdf", 7, Original);
        var gradeEight = await Upload(client, "copy.pdf", 8, Original);
        await Upload(client, "same.pdf", 7, Different);
        var files = new[]
        {
            Local("renamed.pdf", 7, Original), Local("renamed.pdf", 9, Original),
            Local("same.pdf", 7, [0]), Local("same.pdf", 9, [0]), Local("missing.pdf", 7, [0])
        };

        var matches = await Compare(client, files);

        Assert.Equal(["matched", "otherGrade", "updated", "review", "missing"], matches.Select(x => x.Status));
        Assert.Equal([gradeEight.Id, gradeSeven.Id], matches[0].Identical.Select(x => x.Id));
        Assert.Equal(files.Select(x => x.Id), matches.Select(x => x.Id));
        Assert.Equal(3, await fixture.CountDocumentsAsync());
    }

    [Fact]
    public async Task Unknown_grade_checks_hashes_globally_and_keeps_incomplete_matches_uncertain()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        await Upload(client, "website.pdf", 11, Original);
        var local = Local("renamed.pdf", 5, Original) with { Grade = null, GradeUnknown = true };
        var missing = Local("missing.pdf", 5, [0]) with { Grade = null, GradeUnknown = true };
        Assert.Equal(["matched", "missing"], (await Compare(client, local, missing)).Select(x => x.Status));
        await fixture.ClearDocumentContentHashesAsync();
        Assert.Equal("review", Assert.Single(await Compare(client, local)).Status);
    }

    [Fact]
    public async Task Archive_preserves_grade_paths_original_content_and_case_insensitive_collisions()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var first = await Upload(client, "Material.pdf", 7, Original);
        var second = await Upload(client, "material.pdf", 7, Different);
        var general = await Upload(client, "general.pdf", null, Original);
        var reserved = await Upload(client, "CON.pdf", 11, Original);
        using var response = await client.PostAsJsonAsync(Route + "/archive", new[] { first.Id, second.Id, general.Id, reserved.Id });
        response.EnsureSuccessStatusCode();
        Assert.Equal("application/zip", response.Content.Headers.ContentType?.MediaType);
        await using var bytes = new MemoryStream(await response.Content.ReadAsByteArrayAsync());
        using var archive = new ZipArchive(bytes);
        Assert.Equal(["MathArchive-missing/7/Material.pdf", "MathArchive-missing/7/material (2).pdf",
            "MathArchive-missing/общее/general.pdf", "MathArchive-missing/11/_CON.pdf"], archive.Entries.Select(x => x.FullName));
        await using var source = archive.Entries[1].Open();
        using var entry = new MemoryStream();
        await source.CopyToAsync(entry);
        Assert.Equal(Different, entry.ToArray());
        Assert.Equal(0, (await fixture.FindDocumentAsync(first.Id))!.DownloadCount);
    }

    [Fact]
    public async Task Archive_rejects_duplicate_ids_and_fails_if_any_file_is_unavailable()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var material = await Upload(client, "available.pdf", 7, Original);
        using var duplicates = await client.PostAsJsonAsync(Route + "/archive", new[] { material.Id, material.Id });
        Assert.Equal(HttpStatusCode.BadRequest, duplicates.StatusCode);

        var missing = await Upload(client, "missing.pdf", 11, Different);
        var document = await fixture.FindDocumentAsync(missing.Id);
        File.Delete(Path.Combine(fixture.StorageRoot, document!.StoredFileName));
        using var incomplete = await client.PostAsJsonAsync(Route + "/archive", new[] { material.Id, missing.Id });
        Assert.Equal(HttpStatusCode.NotFound, incomplete.StatusCode);
    }

    [Fact]
    public async Task Scope_includes_only_requested_grades_including_general()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var gradeSeven = await Upload(client, "seven.pdf", 7, Original);
        var general = await Upload(client, "general.pdf", null, Original);
        await Upload(client, "eight.pdf", 8, Different);

        using var response = await client.PostAsJsonAsync(Route + "/scope", new int?[] { 7, null });
        response.EnsureSuccessStatusCode();
        var materials = (await response.Content.ReadFromJsonAsync<ReconciliationMaterial[]>())!;
        Assert.Equal([general.Id, gradeSeven.Id], materials.Select(x => x.Id));
        Assert.All(materials, material => Assert.Equal(Hash(Original), material.Hash));
    }

    [Fact]
    public async Task Index_resumes_processes_readable_files_and_leaves_failed_rows_for_retry()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var documents = new List<DocumentDto>();
        for (var i = 0; i < LocalReconciliationService.BackfillBatchSize + 1; i++)
            documents.Add(await Upload(client, $"file-{i:00}.pdf", 8, Original));

        await fixture.ClearDocumentContentHashesAsync();
        var damaged = await fixture.FindDocumentAsync(documents[0].Id);
        var damagedPath = Path.Combine(fixture.StorageRoot, damaged!.StoredFileName);
        await File.WriteAllBytesAsync(damagedPath, [0]);

        var pending = Assert.Single(await Compare(client, Local("renamed.pdf", 7, Original)));
        Assert.Equal("review", pending.Status);
        Assert.True(pending.Incomplete);

        var first = await Index(client);
        Assert.NotNull(first.Cursor);
        var second = await Index(client, first.Cursor);
        Assert.Null(second.Cursor);
        Assert.Equal(documents.Count - 1, first.Indexed + second.Indexed);
        Assert.Equal(1, first.Failed + second.Failed);
        Assert.Equal("otherGrade", Assert.Single(await Compare(client, Local("renamed.pdf", 7, Original))).Status);

        await File.WriteAllBytesAsync(damagedPath, Original);
        Assert.Equal(1, (await Index(client)).Indexed);
        Assert.Equal(0, (await Index(client)).Checked);
    }

    [Fact]
    public async Task Reviewed_replacement_preserves_identity_and_refuses_stale_edits()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var existing = await Upload(client, "material.pdf", 7, Original);
        var candidate = Assert.Single(Assert.Single(await Compare(client, Local("material.pdf", 7, Different))).SameName);
        using var update = Form("material.pdf", 7, Different);
        update.Add(new StringContent(candidate.UpdatedAt.ToString("O")), "expectedUpdatedAt");
        update.Add(new StringContent(Hash(Different)), "expectedContentHash");
        using var response = await client.PutAsync("/api/admin/documents/" + existing.Id, update);
        response.EnsureSuccessStatusCode();
        var revised = (await response.Content.ReadFromJsonAsync<DocumentDto>(fixture.JsonOptions))!;
        Assert.Equal(existing.Id, revised.Id);
        Assert.Equal("matched", Assert.Single(await Compare(client, Local("renamed.pdf", 7, Different))).Status);

        var publicPath = "/api/documents/" + existing.Id + "/preview";
        Assert.Equal(Different, await client.GetByteArrayAsync(publicPath));
        using var stale = Form("material.pdf", 7, Original);
        stale.Add(new StringContent(candidate.UpdatedAt.ToString("O")), "expectedUpdatedAt");
        Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsync("/api/admin/documents/" + existing.Id, stale)).StatusCode);
        Assert.Equal(Different, await client.GetByteArrayAsync(publicPath));
    }

    [Fact]
    public async Task Reviewed_upload_rechecks_hash_and_duplicate_in_target_grade()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        await Upload(client, "original.pdf", 7, Original);
        using var changed = Form("rename.pdf", 8, Original);
        changed.Add(new StringContent(Hash(Different)), "expectedContentHash");
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync("/api/admin/documents", changed)).StatusCode);

        using var duplicate = Form("rename.pdf", 7, Original);
        duplicate.Add(new StringContent(Hash(Original)), "expectedContentHash");
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync("/api/admin/documents", duplicate)).StatusCode);
        Assert.Single(Directory.EnumerateFiles(fixture.StorageRoot));

        using var anotherGrade = Form("rename.pdf", 8, Original);
        anotherGrade.Add(new StringContent(Hash(Original)), "expectedContentHash");
        Assert.Equal(HttpStatusCode.Created, (await client.PostAsync("/api/admin/documents", anotherGrade)).StatusCode);
    }

    [Fact]
    public async Task Endpoints_require_admin_and_validate_comparison_metadata()
    {
        using var anonymous = fixture.CreateClient();
        using var student = fixture.CreateForbiddenClient();
        using var admin = await fixture.CreateAuthorizedClientAsync();
        foreach (var (suffix, body) in new (string, object?)[]
        {
            ("/compare", new[] { Local("file.pdf", 5, Original) }), ("/scope", new[] { 5 }), ("/index", null),
            ("/archive", new[] { Guid.NewGuid() })
        })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(Route + suffix, body)).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await student.PostAsJsonAsync(Route + suffix, body)).StatusCode);
        }
        var file = Local("file.pdf", 5, Original);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsJsonAsync(Route + "/compare", new[]
        {
            new { file.Id, file.Hash, file.FileName, file.Size }
        })).StatusCode);
        foreach (var input in new[]
        {
            new[] { file with { Hash = "invalid" } }, new[] { file with { FileName = "../file.pdf" } },
            new[] { file with { Grade = 12 } }, new[] { file with { Size = 0 } }, new[] { file, file },
            Enumerable.Range(0, 101).Select(_ => file with { Id = Guid.NewGuid() }).ToArray()
        })
            Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsJsonAsync(Route + "/compare", input)).StatusCode);
    }

    private static async Task<HashBackfillResult> Index(HttpClient client, Guid? cursor = null)
    {
        using var response = await client.PostAsync(Route + "/index" + (cursor.HasValue ? "?after=" + cursor : ""), null);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<HashBackfillResult>())!;
    }

    private static async Task<ReconciliationMatch[]> Compare(HttpClient client, params LocalFileReference[] files)
    {
        using var response = await client.PostAsJsonAsync(Route + "/compare", files);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ReconciliationMatch[]>())!;
    }

    private static LocalFileReference Local(string name, int grade, byte[] content) =>
        new(Guid.NewGuid(), Hash(content), name, content.Length, grade);
    private static string Hash(byte[] content) => Convert.ToHexString(SHA256.HashData(content));

    private async Task<DocumentDto> Upload(HttpClient client, string name, int? grade, byte[] bytes)
    {
        using var form = Form(name, grade, bytes);
        using var response = await client.PostAsync("/api/admin/documents", form);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<DocumentDto>(fixture.JsonOptions))!;
    }

    private static MultipartFormDataContent Form(string name, int? grade, byte[] bytes)
    {
        var form = new MultipartFormDataContent();
        form.Add(new StringContent(name), "title");
        form.Add(new StringContent("Алгебра"), "topic");
        form.Add(new StringContent("Formula"), "documentType");
        if (grade.HasValue)
            form.Add(new StringContent(grade.ToString()!), "grade");
        var file = new ByteArrayContent(bytes);
        file.Headers.ContentType = new("application/pdf");
        form.Add(file, "file", name);
        return form;
    }
}
