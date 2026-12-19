using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using MathArchive.Application.Common;
using MathArchive.Application.Documents;
using MathArchive.Application.Files;
using MathArchive.Domain.Documents;
using MathArchive.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Mvc;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class DocumentApiIntegrationTests(ApiIntegrationFixture fixture) : IAsyncLifetime
{
    public Task InitializeAsync() => fixture.ResetAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task UploadDocument_WhenRequestIsValid_PersistsMetadataAndFile()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var content = CreateDocumentForm(title: "Valid upload", grade: 7, topic: "Алгебра", fileBytes: [1, 2, 3, 4]);

        var response = await client.PostAsync("/api/admin/documents", content);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var document = await ReadJsonAsync<DocumentDto>(response);
        Assert.Equal("Valid upload", document.Title);
        Assert.Equal(7, document.Grade);
        Assert.Equal(DocumentType.Formula, document.DocumentType);
        Assert.Equal(0, document.DisplayOrder);

        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        Assert.Equal("material.pdf", persisted.OriginalFileName);
        Assert.True(File.Exists(Path.Combine(fixture.StorageRoot, persisted.StoredFileName)));
    }

    [Fact]
    public async Task Activation_preserves_file_and_history_and_gates_every_public_document_read()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        using var publicClient = fixture.CreateClient();
        using var student = fixture.CreateForbiddenClient();
        using var upload = CreateDocumentForm(title: "Lifecycle example", grade: 7, topic: "Окрема тема", fileBytes: [1, 2, 3, 4]);
        var created = await ReadJsonAsync<DocumentDto>(await admin.PostAsync("/api/admin/documents", upload));
        Assert.True(created.IsActive);
        var path = $"/api/documents/{created.Id}";
        var adminPath = $"/api/admin/documents/{created.Id}";
        var activation = adminPath + "/activation";
        using var beforeDownload = await publicClient.GetAsync(path + "/download");
        beforeDownload.EnsureSuccessStatusCode();
        Assert.True(beforeDownload.Headers.CacheControl!.NoStore);
        var before = (await fixture.FindDocumentAsync(created.Id))!;

        Assert.Equal(HttpStatusCode.Unauthorized, (await publicClient.PatchAsJsonAsync(activation, new { isActive = false })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await student.PatchAsJsonAsync(activation, new { isActive = false })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PatchAsJsonAsync(activation, new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive = false })).StatusCode);
        var hidden = (await fixture.FindDocumentAsync(created.Id))!;
        Assert.False(hidden.IsActive);
        using var duplicate = CreateDocumentForm(title: "Reviewed duplicate", fileBytes: [1, 2, 3, 4]);
        duplicate.Add(new StringContent(hidden.ContentHash!), "ExpectedContentHash");
        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsync("/api/admin/documents", duplicate)).StatusCode);
        Assert.Single(Directory.EnumerateFiles(fixture.StorageRoot));
        Assert.NotNull(hidden.DeactivatedAtUtc);
        var repeats = await Task.WhenAll(admin.PatchAsJsonAsync(activation, new { isActive = false }),
            admin.PatchAsJsonAsync(activation, new { isActive = false }));
        Assert.All(repeats, response => Assert.Equal(HttpStatusCode.NoContent, response.StatusCode));
        Assert.Equal(hidden.DeactivatedAtUtc, (await fixture.FindDocumentAsync(created.Id))!.DeactivatedAtUtc);

        foreach (var suffix in new[] { "", "/preview", "/download", "/trainer" })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await publicClient.GetAsync(path + suffix)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync(path + suffix)).StatusCode);
        }
        using var secondUpload = CreateDocumentForm(title: "Lifecycle visible", grade: 7);
        var visible = await ReadJsonAsync<DocumentDto>(await admin.PostAsync("/api/admin/documents", secondUpload));
        const string filters = "search=Lifecycle&grade=7&pageSize=1";
        var list = await ReadJsonAsync<PagedResult<DocumentDto>>(await publicClient.GetAsync("/api/documents?" + filters));
        Assert.Equal(1, list.TotalCount);
        Assert.Equal(1, list.TotalPages);
        Assert.Equal(visible.Id, Assert.Single(list.Items).Id);
        Assert.DoesNotContain("Окрема тема", await publicClient.GetFromJsonAsync<string[]>("/api/documents/topics") ?? []);
        Assert.DoesNotContain(created.Id.ToString(), await publicClient.GetStringAsync("/api/documents/sitemap"));

        var adminList = await ReadJsonAsync<PagedResult<DocumentDto>>(await admin.GetAsync("/api/admin/documents?" + filters + "&isActive=false"));
        Assert.Equal(created.Id, Assert.Single(adminList.Items).Id);
        var counts = await ReadJsonAsync<DocumentActivationCounts>(await admin.GetAsync("/api/admin/documents/activation-counts"));
        Assert.Equal(new DocumentActivationCounts(2, 1, 1), counts);
        Assert.Contains("Окрема тема", await admin.GetFromJsonAsync<string[]>("/api/admin/documents/topics") ?? []);
        Assert.Equal(HttpStatusCode.Unauthorized, (await publicClient.GetAsync(adminPath + "/preview")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await student.GetAsync(adminPath + "/download")).StatusCode);
        Assert.Equal(await beforeDownload.Content.ReadAsByteArrayAsync(), await admin.GetByteArrayAsync(adminPath + "/preview"));
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync(adminPath + "/download")).StatusCode);

        using var edit = CreateDocumentForm(title: "Edited while hidden", grade: 7, includeFile: false);
        edit.Add(new StringContent("true"), "isActive");
        var edited = await ReadJsonAsync<DocumentDto>(await admin.PutAsync(adminPath, edit));
        Assert.False(edited.IsActive);
        for (var i = 0; i < 2; i++)
            Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive = true })).StatusCode);
        var restored = (await fixture.FindDocumentAsync(created.Id))!;
        Assert.True(restored.IsActive);
        Assert.Null(restored.DeactivatedAtUtc);
        Assert.Equal(before.StoredFileName, restored.StoredFileName);
        Assert.Equal(before.ContentHash, restored.ContentHash);
        Assert.Equal(before.CreatedAt, restored.CreatedAt);
        Assert.Equal(before.DownloadCount + 1, restored.DownloadCount);
        Assert.Equal(created.Id, (await ReadJsonAsync<DocumentDto>(await publicClient.GetAsync(path))).Id);
        Assert.Contains(created.Id.ToString(), await publicClient.GetStringAsync("/api/documents/sitemap"));
        Assert.True(File.Exists(Path.Combine(fixture.StorageRoot, restored.StoredFileName)));

        Assert.Equal(HttpStatusCode.NoContent, (await admin.PatchAsJsonAsync(activation, new { isActive = false })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync(adminPath)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PatchAsJsonAsync(activation, new { isActive = true })).StatusCode);
        Assert.False(File.Exists(Path.Combine(fixture.StorageRoot, restored.StoredFileName)));
    }

    [Fact]
    public async Task Migration_activates_existing_rows_without_changing_metadata()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm();
        var created = await ReadJsonAsync<DocumentDto>(await admin.PostAsync("/api/admin/documents", upload));
        await using var db = Context();
        var migrator = db.GetService<IMigrator>();
        try { await migrator.MigrateAsync("20261209130000_AddNoraBehaviorSettings"); }
        finally { await migrator.MigrateAsync(); }

        var migrated = await db.Documents.AsNoTracking().SingleAsync(x => x.Id == created.Id);
        Assert.True(migrated.IsActive);
        Assert.Null(migrated.DeactivatedAtUtc);
        Assert.Equal(created.Title, migrated.Title);
        Assert.True(File.Exists(Path.Combine(fixture.StorageRoot, migrated.StoredFileName)));
    }

    [Fact]
    public async Task Activation_serializes_with_concurrent_edit_delete_and_cancellation()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm();
        var document = await ReadJsonAsync<DocumentDto>(await admin.PostAsync("/api/admin/documents", upload));
        var path = $"/api/admin/documents/{document.Id}";
        using var edit = CreateDocumentForm(title: "Concurrent edit", includeFile: false);
        var results = await Task.WhenAll(admin.PutAsync(path, edit),
            admin.PatchAsJsonAsync(path + "/activation", new { isActive = false }));
        Assert.Equal(HttpStatusCode.OK, results[0].StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, results[1].StatusCode);

        await using var lockDb = Context();
        await using (var transaction = await lockDb.Database.BeginTransactionAsync())
        {
            await lockDb.Database.ExecuteSqlInterpolatedAsync($"SELECT id FROM documents WHERE id = {document.Id} FOR UPDATE");
            await using var writer = Context();
            using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(300));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                new DocumentRepository(writer).SetActivationAsync(document.Id, true, DateTimeOffset.UtcNow, cancellation.Token));
        }
        var afterCancel = (await fixture.FindDocumentAsync(document.Id))!;
        Assert.False(afterCancel.IsActive);
        Assert.Equal("Concurrent edit", afterCancel.Title);

        var toggles = await Task.WhenAll(admin.PatchAsJsonAsync(path + "/activation", new { isActive = true }),
            admin.PatchAsJsonAsync(path + "/activation", new { isActive = false }));
        Assert.All(toggles, response => Assert.Equal(HttpStatusCode.NoContent, response.StatusCode));
        var afterToggle = (await fixture.FindDocumentAsync(document.Id))!;
        Assert.Equal(afterToggle.IsActive, afterToggle.DeactivatedAtUtc is null);
        var deleteRace = await Task.WhenAll(admin.DeleteAsync(path),
            admin.PatchAsJsonAsync(path + "/activation", new { isActive = true }));
        Assert.Equal(HttpStatusCode.NoContent, deleteRace[0].StatusCode);
        Assert.Contains(deleteRace[1].StatusCode, new[] { HttpStatusCode.NoContent, HttpStatusCode.NotFound });
        Assert.Null(await fixture.FindDocumentAsync(document.Id));
        Assert.False(File.Exists(Path.Combine(fixture.StorageRoot, afterCancel.StoredFileName)));
    }

    private MathArchiveDbContext Context() =>
        new(new DbContextOptionsBuilder<MathArchiveDbContext>().UseNpgsql(fixture.ConnectionString).Options);

    [Fact]
    public async Task DocumentOrder_NormalizesSelectedClassAndPublicListPlacesUnorderedDocumentsLast()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var firstUpload = CreateDocumentForm(title: "First ordered", grade: 7);
        using var secondUpload = CreateDocumentForm(title: "Second ordered", grade: 7);
        using var otherClassUpload = CreateDocumentForm(title: "Other class", grade: 8);
        var first = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", firstUpload));
        var second = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", secondUpload));
        var otherClass = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", otherClassUpload));

        var reorderResponse = await client.PutAsJsonAsync(
            "/api/admin/classes/7/documents/order",
            new { documentIds = new[] { second.Id, first.Id } });

        Assert.Equal(HttpStatusCode.OK, reorderResponse.StatusCode);
        var reordered = await ReadJsonAsync<List<DocumentDto>>(reorderResponse);
        Assert.Equal([second.Id, first.Id], reordered.Select(item => item.Id));
        Assert.Equal([1, 2], reordered.Select(item => item.DisplayOrder));
        Assert.Equal(0, (await fixture.FindDocumentAsync(otherClass.Id))?.DisplayOrder);

        using var unorderedUpload = CreateDocumentForm(title: "New unordered", grade: 7);
        var unordered = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", unorderedUpload));
        var publicPage = await ReadJsonAsync<PagedResult<DocumentDto>>(
            await client.GetAsync("/api/documents?grade=7&page=1&pageSize=12"));
        var relevantIds = publicPage.Items.Select(item => item.Id).ToList();
        Assert.Equal([second.Id, first.Id, unordered.Id], relevantIds);
        Assert.Equal(0, publicPage.Items[^1].DisplayOrder);
    }

    [Fact]
    public async Task DocumentOrder_RejectsMissingDuplicateUnknownAndOtherClassIds()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var firstUpload = CreateDocumentForm(title: "Order validation first", grade: 7);
        using var secondUpload = CreateDocumentForm(title: "Order validation second", grade: 7);
        using var otherUpload = CreateDocumentForm(title: "Order validation other", grade: 8);
        var first = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", firstUpload));
        var second = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", secondUpload));
        var other = await ReadJsonAsync<DocumentDto>(await client.PostAsync("/api/admin/documents", otherUpload));

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(
            "/api/admin/classes/7/documents/order", new { documentIds = new[] { first.Id } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(
            "/api/admin/classes/7/documents/order", new { documentIds = new[] { first.Id, first.Id } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(
            "/api/admin/classes/7/documents/order", new { documentIds = new[] { first.Id, Guid.NewGuid() } })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(
            "/api/admin/classes/7/documents/order", new { documentIds = new[] { first.Id, other.Id } })).StatusCode);

        Assert.Equal(0, (await fixture.FindDocumentAsync(first.Id))?.DisplayOrder);
        Assert.Equal(0, (await fixture.FindDocumentAsync(second.Id))?.DisplayOrder);
        Assert.Equal(0, (await fixture.FindDocumentAsync(other.Id))?.DisplayOrder);
    }

    [Fact]
    public async Task DocumentOrder_RequiresAdministrator()
    {
        using var anonymous = fixture.CreateClient();
        using var nonAdmin = fixture.CreateForbiddenClient();

        Assert.Equal(HttpStatusCode.Unauthorized,
            (await anonymous.GetAsync("/api/admin/classes/7/documents/order")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,
            (await nonAdmin.PutAsJsonAsync("/api/admin/classes/7/documents/order", new { documentIds = Array.Empty<Guid>() })).StatusCode);
    }


    [Fact]
    public async Task GetDocuments_WhenUnfiltered_SortsByGradeBeforeCreatedDate()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var gradeNine = CreateDocumentForm(title: "Grade 9 item", grade: 9);
        using var general = CreateDocumentForm(title: "General sorted item", grade: null);
        using var gradeFive = CreateDocumentForm(title: "Grade 5 item", grade: 5);
        await client.PostAsync("/api/admin/documents", gradeNine);
        await client.PostAsync("/api/admin/documents", general);
        await client.PostAsync("/api/admin/documents", gradeFive);

        var response = await client.GetAsync("/api/documents?page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        var sortedItems = page.Items
            .Where(x => x.Title is "Grade 5 item" or "Grade 9 item" or "General sorted item")
            .ToList();
        Assert.Collection(
            sortedItems,
            item => Assert.Equal(5, item.Grade),
            item => Assert.Equal(9, item.Grade),
            item => Assert.Null(item.Grade));
    }
    [Fact]
    public async Task GetDocuments_WhenFilteredAndPaged_ReturnsExpectedPage()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var first = CreateDocumentForm(title: "Algebra page item", grade: 7, topic: "Алгебра");
        using var second = CreateDocumentForm(title: "Geometry page item", grade: 8, topic: "Геометрія", documentType: DocumentType.Test);
        await client.PostAsync("/api/admin/documents", first);
        await client.PostAsync("/api/admin/documents", second);

        var response = await client.GetAsync("/api/documents?grade=7&page=1&pageSize=1");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Equal(1, page.Page);
        Assert.Equal(1, page.PageSize);
        Assert.True(page.TotalCount >= 1);
        Assert.Single(page.Items);
        Assert.Equal(7, page.Items[0].Grade);
    }

    [Fact]
    public async Task GetDocuments_WhenDateClassAndTopicFiltersAreApplied_ReturnsFilteredTotalAndNewestFirstPage()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var topic = $"Date filter {Guid.NewGuid():N}";
        using var olderMatch = CreateDocumentForm(title: "Older date match", grade: 7, topic: topic);
        using var newerMatch = CreateDocumentForm(title: "Newer date match", grade: 7, topic: topic);
        using var otherGrade = CreateDocumentForm(title: "Other grade date item", grade: 8, topic: topic);
        await client.PostAsync("/api/admin/documents", olderMatch);
        await client.PostAsync("/api/admin/documents", newerMatch);
        await client.PostAsync("/api/admin/documents", otherGrade);
        var today = DateTime.UtcNow.ToString("yyyy-MM-dd");

        var response = await client.GetAsync(
            $"/api/documents?grade=7&topic={Uri.EscapeDataString(topic)}&createdFrom={today}&createdTo={today}&sort=CreatedAtDescending&page=1&pageSize=1");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(2, page.TotalPages);
        Assert.Single(page.Items);
        Assert.Equal("Newer date match", page.Items[0].Title);

        var tomorrow = DateTime.UtcNow.AddDays(1).ToString("yyyy-MM-dd");
        var emptyResponse = await client.GetAsync(
            $"/api/documents?topic={Uri.EscapeDataString(topic)}&createdFrom={tomorrow}&page=1&pageSize=12");
        var emptyPage = await ReadJsonAsync<PagedResult<DocumentDto>>(emptyResponse);
        Assert.Equal(0, emptyPage.TotalCount);
        Assert.Empty(emptyPage.Items);
    }

    [Fact]
    public async Task GetDocuments_WhenDateRangeIsInvalid_ReturnsValidationProblemDetails()
    {
        using var client = fixture.CreateClient();

        var response = await client.GetAsync("/api/documents?createdFrom=2026-09-10&createdTo=2026-09-09");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await ReadJsonAsync<ValidationProblemDetails>(response);
        Assert.Contains("CreatedTo", problem.Errors.Keys);
    }

    [Fact]
    public async Task GetDocuments_WhenSearchMatchesTopicPartiallyAndCaseInsensitively_ReturnsMatches()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var geometry = CreateDocumentForm(title: "Geometry foundations", grade: 7, topic: "Основи геометрії");
        using var algebra = CreateDocumentForm(title: "Algebra topic", grade: 7, topic: "Алгебра");
        await client.PostAsync("/api/admin/documents", geometry);
        await client.PostAsync("/api/admin/documents", algebra);

        var search = Uri.EscapeDataString("ГЕОМ");
        var response = await client.GetAsync($"/api/documents?search={search}&page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Contains(page.Items, x => x.Title == "Geometry foundations");
        Assert.DoesNotContain(page.Items, x => x.Title == "Algebra topic");
    }

    [Fact]
    public async Task GetDocuments_WhenSearchHasWhitespace_TrimsBeforeFiltering()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var geometry = CreateDocumentForm(title: "Trimmed geometry", grade: 7, topic: "Геометрична прогресія");
        using var algebra = CreateDocumentForm(title: "Trimmed algebra", grade: 7, topic: "Алгебра");
        await client.PostAsync("/api/admin/documents", geometry);
        await client.PostAsync("/api/admin/documents", algebra);

        var search = Uri.EscapeDataString("  прогрес  ");
        var response = await client.GetAsync($"/api/documents?search={search}&page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Contains(page.Items, x => x.Title == "Trimmed geometry");
        Assert.DoesNotContain(page.Items, x => x.Title == "Trimmed algebra");
    }

    [Fact]
    public async Task GetDocuments_WhenSearchIsEmpty_DoesNotFilterByTopic()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var geometry = CreateDocumentForm(title: "Empty topic geometry", grade: 7, topic: "Геометрія");
        using var algebra = CreateDocumentForm(title: "Empty topic algebra", grade: 7, topic: "Алгебра");
        await client.PostAsync("/api/admin/documents", geometry);
        await client.PostAsync("/api/admin/documents", algebra);

        var search = Uri.EscapeDataString("   ");
        var response = await client.GetAsync($"/api/documents?search={search}&page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Contains(page.Items, x => x.Title == "Empty topic geometry");
        Assert.Contains(page.Items, x => x.Title == "Empty topic algebra");
    }

    [Fact]
    public async Task GetDocuments_WhenClassAndSearchAreProvided_CombinesFiltersBeforePagination()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var gradeSevenGeometry = CreateDocumentForm(title: "Grade 7 geometry", grade: 7, topic: "Геометрія");
        using var gradeEightGeometry = CreateDocumentForm(title: "Grade 8 geometry", grade: 8, topic: "Геометрія");
        using var gradeSevenAlgebra = CreateDocumentForm(title: "Grade 7 algebra", grade: 7, topic: "Алгебра");
        await client.PostAsync("/api/admin/documents", gradeSevenGeometry);
        await client.PostAsync("/api/admin/documents", gradeEightGeometry);
        await client.PostAsync("/api/admin/documents", gradeSevenAlgebra);

        var search = Uri.EscapeDataString("геом");
        var response = await client.GetAsync($"/api/documents?grade=7&search={search}&page=1&pageSize=1");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Equal(1, page.TotalCount);
        Assert.Single(page.Items);
        Assert.Equal("Grade 7 geometry", page.Items[0].Title);
    }

    [Fact]
    public async Task GetDocuments_WhenSearchMatchesMultipleTopicRows_PaginatesMatchingResults()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var first = CreateDocumentForm(title: "Paged geometry one", grade: 7, topic: "Геометрія");
        using var second = CreateDocumentForm(title: "Paged geometry two", grade: 7, topic: "Основи геометрії");
        using var algebra = CreateDocumentForm(title: "Paged algebra", grade: 7, topic: "Алгебра");
        await client.PostAsync("/api/admin/documents", first);
        await client.PostAsync("/api/admin/documents", second);
        await client.PostAsync("/api/admin/documents", algebra);

        var search = Uri.EscapeDataString("геом");
        var response = await client.GetAsync($"/api/documents?search={search}&page=2&pageSize=1");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(2, page.TotalPages);
        Assert.Equal(2, page.Page);
        Assert.Single(page.Items);
        Assert.Contains("геом", page.Items[0].Topic, StringComparison.OrdinalIgnoreCase);
    }


    [Fact]
    public async Task UploadDocument_WhenGradeIsOmitted_CreatesGeneralMaterial()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var content = CreateDocumentForm(title: "General assessment criteria", grade: null, topic: "Оцінювання", documentType: DocumentType.MethodicalMaterial);

        var response = await client.PostAsync("/api/admin/documents", content);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var document = await ReadJsonAsync<DocumentDto>(response);
        Assert.Null(document.Grade);
        Assert.Equal("Оцінювання", document.Topic);

        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        Assert.Null(persisted.Grade);
    }

    [Fact]
    public async Task UpdateDocument_WhenGradeSpecificBecomesGeneral_ClearsGrade()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm(title: "Grade specific", grade: 7);
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);
        using var update = CreateDocumentForm(title: "Now general", grade: null, topic: "Довідка", documentType: DocumentType.Theory, includeFile: false);

        var response = await client.PutAsync($"/api/admin/documents/{document.Id}", update);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await ReadJsonAsync<DocumentDto>(response);
        Assert.Null(updated.Grade);
        Assert.Equal("Now general", updated.Title);
        Assert.Null((await fixture.FindDocumentAsync(document.Id))?.Grade);
    }

    [Fact]
    public async Task UpdateDocument_WhenGeneralBecomesGradeSpecific_SetsGrade()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm(title: "General material", grade: null);
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);
        using var update = CreateDocumentForm(title: "Grade material", grade: 9, topic: "Геометрія", documentType: DocumentType.Test, includeFile: false);

        var response = await client.PutAsync($"/api/admin/documents/{document.Id}", update);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await ReadJsonAsync<DocumentDto>(response);
        Assert.Equal(9, updated.Grade);
        Assert.Equal(9, (await fixture.FindDocumentAsync(document.Id))?.Grade);
    }

    [Fact]
    public async Task GetDocuments_WhenUnfiltered_IncludesGradeSpecificAndGeneralMaterials()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var gradeSpecific = CreateDocumentForm(title: "Grade item", grade: 7);
        using var general = CreateDocumentForm(title: "General item", grade: null, topic: "Довідка");
        await client.PostAsync("/api/admin/documents", gradeSpecific);
        await client.PostAsync("/api/admin/documents", general);

        var response = await client.GetAsync("/api/documents?page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Contains(page.Items, x => x.Grade == 7);
        Assert.Contains(page.Items, x => x.Grade is null);
    }

    [Fact]
    public async Task GetDocuments_WhenGeneralOnly_ReturnsGeneralMaterials()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var gradeSpecific = CreateDocumentForm(title: "Grade item", grade: 7);
        using var general = CreateDocumentForm(title: "General item", grade: null, topic: "Довідка");
        await client.PostAsync("/api/admin/documents", gradeSpecific);
        await client.PostAsync("/api/admin/documents", general);

        var response = await client.GetAsync("/api/documents?generalOnly=true&page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.NotEmpty(page.Items);
        Assert.All(page.Items, item => Assert.Null(item.Grade));
    }

    [Fact]
    public async Task GetDocuments_WhenSearchMatchesGeneralMaterial_ReturnsIt()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var content = CreateDocumentForm(title: "Загальні критерії оцінювання", grade: null, topic: "Оцінювання");
        await client.PostAsync("/api/admin/documents", content);

        var response = await client.GetAsync("/api/documents?search=критерії&page=1&pageSize=12");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await ReadJsonAsync<PagedResult<DocumentDto>>(response);
        Assert.Contains(page.Items, x => x.Title == "Загальні критерії оцінювання" && x.Grade is null);
    }
    [Fact]
    public async Task DownloadDocument_WhenFileExists_ReturnsContentAndIncrementsDownloadCount()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var bytes = new byte[] { 9, 8, 7, 6 };
        using var upload = CreateDocumentForm(title: "Downloadable", fileBytes: bytes);
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);

        var response = await client.GetAsync($"/api/documents/{document.Id}/download");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/pdf", response.Content.Headers.ContentType?.MediaType);
        var downloadName = response.Content.Headers.ContentDisposition?.FileNameStar ?? response.Content.Headers.ContentDisposition?.FileName ?? string.Empty;
        Assert.StartsWith("Downloadable_", downloadName);
        Assert.EndsWith(".pdf", downloadName);
        Assert.Equal(bytes, await response.Content.ReadAsByteArrayAsync());

        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        Assert.Equal(1, persisted.DownloadCount);
    }

    [Fact]
    public async Task PreviewDocument_WhenFileExists_ReturnsContentWithoutIncrementingDownloadCount()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        var bytes = new byte[] { 4, 5, 6, 7 };
        using var upload = CreateDocumentForm(title: "Previewable", fileBytes: bytes);
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);

        var response = await client.GetAsync($"/api/documents/{document.Id}/preview");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/pdf", response.Content.Headers.ContentType?.MediaType);
        Assert.Null(response.Content.Headers.ContentDisposition);
        Assert.Equal(bytes, await response.Content.ReadAsByteArrayAsync());

        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        Assert.Equal(0, persisted.DownloadCount);
    }

    [Fact]
    public async Task DownloadDocument_WhenDocumentDoesNotExist_ReturnsProblemDetailsNotFound()
    {
        using var client = fixture.CreateClient();

        var response = await client.GetAsync($"/api/documents/{Guid.NewGuid()}/download");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal("Material not found", problem.Title);
        Assert.Equal(StatusCodes.Status404NotFound, problem.Status);
    }

    [Fact]
    public async Task DownloadDocument_WhenPhysicalFileIsMissing_ReturnsControlledNotFoundProblemDetails()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm(title: "Missing physical file");
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);
        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        File.Delete(Path.Combine(fixture.StorageRoot, persisted.StoredFileName));

        var response = await client.GetAsync($"/api/documents/{document.Id}/download");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal("Material file not found", problem.Title);
        Assert.Equal("The file associated with this material is unavailable.", problem.Detail);
        Assert.Equal(StatusCodes.Status404NotFound, problem.Status);
    }

    [Fact]
    public async Task DeleteDocument_WhenDocumentExists_RemovesMetadataAndFile()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var upload = CreateDocumentForm(title: "Delete me");
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);
        var persisted = await fixture.FindDocumentAsync(document.Id);
        Assert.NotNull(persisted);
        var filePath = Path.Combine(fixture.StorageRoot, persisted.StoredFileName);
        Assert.True(File.Exists(filePath));

        var response = await client.DeleteAsync($"/api/admin/documents/{document.Id}");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Null(await fixture.FindDocumentAsync(document.Id));
        Assert.False(File.Exists(filePath));
    }

    [Fact]
    public async Task DeleteDocument_WhenDocumentDoesNotExist_ReturnsProblemDetailsNotFound()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();

        var response = await client.DeleteAsync($"/api/admin/documents/{Guid.NewGuid()}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal("Material not found", problem.Title);
    }

    [Fact]
    public async Task UploadDocument_WhenFileIsMissing_ReturnsValidationProblemDetails()
    {
        using var client = await fixture.CreateAuthorizedClientAsync();
        using var content = CreateDocumentForm(includeFile: false);

        var response = await client.PostAsync("/api/admin/documents", content);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await ReadJsonAsync<ValidationProblemDetails>(response);
        Assert.Equal(StatusCodes.Status400BadRequest, problem.Status);
        Assert.Contains("file", problem.Errors.Keys);
    }

    [Fact]
    public async Task AdminEndpoint_WhenUnauthenticated_ReturnsUnauthorizedProblemDetails()
    {
        using var client = fixture.CreateClient();

        var response = await client.PostAsync("/api/admin/documents", CreateDocumentForm());

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal("Unauthorized", problem.Title);
        Assert.Equal(StatusCodes.Status401Unauthorized, problem.Status);
    }

    [Fact]
    public async Task AdminEndpoint_WhenAuthenticatedWithoutAdminRole_ReturnsForbiddenProblemDetails()
    {
        using var client = fixture.CreateForbiddenClient();

        var response = await client.DeleteAsync($"/api/admin/documents/{Guid.NewGuid()}");

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal("Forbidden", problem.Title);
        Assert.Equal(StatusCodes.Status403Forbidden, problem.Status);
    }

    [Fact]
    public async Task UploadDocument_WhenFileStorageFails_DoesNotPersistMetadata()
    {
        await using var factory = fixture.CreateFactoryWithStorageFailure(new FailingSaveStorage());
        using var client = await CreateAuthorizedClientAsync(factory);
        using var content = CreateDocumentForm(title: "Storage failure");

        var response = await client.PostAsync("/api/admin/documents", content);

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var problem = await ReadJsonAsync<ProblemDetails>(response);
        Assert.Equal(StatusCodes.Status500InternalServerError, problem.Status);
        Assert.Equal(0, await fixture.CountDocumentsAsync());
    }

    [Fact]
    public async Task UploadDocument_WhenDatabaseFailsAfterFileCreation_RemovesNewlyCreatedFile()
    {
        var failureStorageRoot = Path.Combine(Path.GetTempPath(), $"matharchive-db-failure-{Guid.NewGuid():N}");
        await using var factory = fixture.CreateFactoryWithConnectionString("Host=127.0.0.1;Port=1;Database=missing;Username=missing;Password=missing", failureStorageRoot, applyMigrationsOnStartup: false);
        using var client = await CreateAuthorizedClientAsync(factory);
        using var content = CreateDocumentForm(title: "Database failure after file");

        var response = await client.PostAsync("/api/admin/documents", content);

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.True(Directory.Exists(failureStorageRoot));
        Assert.Empty(Directory.EnumerateFiles(failureStorageRoot));

        Directory.Delete(failureStorageRoot, recursive: true);
    }

    [Fact]
    public async Task DeleteDocument_WhenFileCleanupFails_StillDeletesDatabaseRecord()
    {
        var storage = new FailingDeleteStorage(fixture.StorageRoot);
        await using var factory = fixture.CreateFactoryWithStorageFailure(storage);
        using var client = await CreateAuthorizedClientAsync(factory);
        using var upload = CreateDocumentForm(title: "Cleanup failure");
        var uploadResponse = await client.PostAsync("/api/admin/documents", upload);
        var document = await ReadJsonAsync<DocumentDto>(uploadResponse);

        var response = await client.DeleteAsync($"/api/admin/documents/{document.Id}");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Null(await fixture.FindDocumentAsync(document.Id));
        Assert.True(storage.DeleteWasAttempted);
        Assert.Single(Directory.EnumerateFiles(fixture.StorageRoot));

        using var recovery = await fixture.CreateAuthorizedClientAsync();
        using var cleanup = await recovery.PostAsJsonAsync("/api/admin/storage/cleanup-orphans",
            new { confirmation = "DELETE ORPHANS" });
        Assert.Equal(HttpStatusCode.OK, cleanup.StatusCode);
        Assert.Empty(Directory.EnumerateFiles(fixture.StorageRoot));
    }

    private async Task<HttpClient> CreateAuthorizedClientAsync(WebApplicationFactory<Program> factory)
    {
        var client = factory.CreateClient();
        var response = await client.PostAsync(
            "/api/auth/login",
            JsonContent.Create(new { username = "admin", password = "admin-password" }));
        response.EnsureSuccessStatusCode();
        var login = await response.Content.ReadFromJsonAsync<LoginResponseForTests>(fixture.JsonOptions)
            ?? throw new InvalidOperationException("Login response was empty.");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", login.Token);
        return client;
    }

    private static MultipartFormDataContent CreateDocumentForm(
        string title = "Integration material",
        int? grade = 7,
        string topic = "Алгебра",
        DocumentType documentType = DocumentType.Formula,
        byte[]? fileBytes = null,
        bool includeFile = true)
    {
        var content = new MultipartFormDataContent
        {
            { new StringContent(title), "Title" },
            { new StringContent("Integration description"), "Description" },
            { new StringContent(topic), "Topic" },
            { new StringContent(documentType.ToString()), "DocumentType" }
        };

        if (grade.HasValue)
        {
            content.Add(new StringContent(grade.Value.ToString()), "Grade");
        }

        if (includeFile)
        {
            var file = new ByteArrayContent(fileBytes ?? [1, 2, 3]);
            file.Headers.ContentType = MediaTypeHeaderValue.Parse("application/pdf");
            content.Add(file, "File", "material.pdf");
        }

        return content;
    }

    private async Task<T> ReadJsonAsync<T>(HttpResponseMessage response)
    {
        var value = await response.Content.ReadFromJsonAsync<T>(fixture.JsonOptions);
        return value ?? throw new InvalidOperationException($"Response body could not be parsed as {typeof(T).Name}.");
    }

    private sealed record LoginResponseForTests(string Token);

    private sealed class FailingSaveStorage : IFileStorage
    {
        public Task<StoredFileResult> SaveAsync(Stream stream, string originalFileName, string contentType, CancellationToken cancellationToken)
        {
            throw new IOException("Simulated file save failure.");
        }

        public Task<Stream?> TryOpenReadAsync(string storedFileName, CancellationToken cancellationToken) => Task.FromResult<Stream?>(null);

        public Task DeleteAsync(string storedFileName, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private sealed class FailingDeleteStorage(string rootPath) : IFileStorage
    {
        public bool DeleteWasAttempted { get; private set; }

        public async Task<StoredFileResult> SaveAsync(Stream stream, string originalFileName, string contentType, CancellationToken cancellationToken)
        {
            Directory.CreateDirectory(rootPath);
            var storedFileName = $"{Guid.NewGuid():N}{Path.GetExtension(originalFileName)}";
            await using var target = File.Create(Path.Combine(rootPath, storedFileName));
            await stream.CopyToAsync(target, cancellationToken);
            return new StoredFileResult(originalFileName, storedFileName, contentType, target.Length);
        }

        public Task<Stream?> TryOpenReadAsync(string storedFileName, CancellationToken cancellationToken)
        {
            return Task.FromResult<Stream?>(File.OpenRead(Path.Combine(rootPath, storedFileName)));
        }

        public Task DeleteAsync(string storedFileName, CancellationToken cancellationToken)
        {
            DeleteWasAttempted = true;
            throw new IOException("Simulated file delete failure.");
        }
    }
}
