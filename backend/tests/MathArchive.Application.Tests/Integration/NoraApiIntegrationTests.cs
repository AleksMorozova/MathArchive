using System.Net;
using System.Net.Http.Json;
using MathArchive.Api.Controllers;

namespace MathArchive.Application.Tests.Integration;

[Collection(ApiIntegrationCollection.Name)]
public sealed class NoraApiIntegrationTests(ApiIntegrationFixture fixture)
{
    private const string PublicSettings = "/api/nora/settings";
    private const string AdminSettings = "/api/admin/nora/settings";
    private static readonly UpdateNoraConfiguration Winter = new(false, "manual", "winter", false,
        "active", false, false, false, false, false, true);

    [Fact]
    public async Task AdminUpdateSurvivesNewHostAndCanBeReadAnonymously()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        using var visitor = fixture.CreateClient();
        var initial = await visitor.GetFromJsonAsync<NoraConfiguration>(PublicSettings);
        Assert.Equal(new NoraConfiguration(true, "automatic", "default", true, null,
            "calm", true, true, true, true, true, false), initial);
        using var save = await admin.PutAsJsonAsync(AdminSettings, Winter);
        save.EnsureSuccessStatusCode();
        var saved = await save.Content.ReadFromJsonAsync<NoraConfiguration>();
        Assert.NotNull(saved?.UpdatedAt);

        await using var restarted = fixture.CreateFactoryWithConnectionString(fixture.ConnectionString, fixture.StorageRoot);
        using var restartedVisitor = restarted.CreateClient();
        Assert.Equal(saved, await restartedVisitor.GetFromJsonAsync<NoraConfiguration>(PublicSettings));
        Assert.False(saved!.IsEnabled);
        Assert.Equal("winter", saved.SelectedAppearance);
        Assert.False(saved.SeasonalEffectsEnabled);
        Assert.Equal("active", saved.BehaviorMode);
        Assert.False(saved.AutonomousExploration);
        Assert.False(saved.HoverReaction);
        Assert.False(saved.SearchReaction);
        Assert.False(saved.DownloadReaction);
        Assert.False(saved.IdleSleep);
        Assert.True(saved.RecentMaterialsHint);

        using var originalClient = await admin.PutAsJsonAsync(AdminSettings, new
        {
            isEnabled = true, appearanceMode = "manual", selectedAppearance = "spring", seasonalEffectsEnabled = true
        });
        originalClient.EnsureSuccessStatusCode();
        var updated = await visitor.GetFromJsonAsync<NoraConfiguration>(PublicSettings);
        Assert.Equal("spring", updated!.SelectedAppearance);
        Assert.Equal(saved with { IsEnabled = true, SelectedAppearance = "spring", SeasonalEffectsEnabled = true,
            UpdatedAt = updated.UpdatedAt }, updated);
    }

    [Fact]
    public async Task InvalidBehaviorModeIsRejected()
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        var before = await admin.GetFromJsonAsync<NoraConfiguration>(PublicSettings);
        using var save = await admin.PutAsJsonAsync(AdminSettings, Winter with { BehaviorMode = "unknown" });
        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
        Assert.Equal(before, await admin.GetFromJsonAsync<NoraConfiguration>(PublicSettings));
    }

    [Fact]
    public async Task UpdateRequiresAdminAndPublicEndpointDoesNotAcceptWrites()
    {
        using var visitor = fixture.CreateClient();
        using var student = await fixture.CreateStudentClientAsync();
        using var nonAdmin = fixture.CreateForbiddenClient();
        using var anonymousSave = await visitor.PutAsJsonAsync(AdminSettings, Winter);
        using var studentSave = await student.PutAsJsonAsync(AdminSettings, Winter);
        using var nonAdminSave = await nonAdmin.PutAsJsonAsync(AdminSettings, Winter);
        using var publicSave = await visitor.PutAsJsonAsync(PublicSettings, Winter);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymousSave.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, studentSave.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, nonAdminSave.StatusCode);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, publicSave.StatusCode);
    }

    [Theory]
    [InlineData("unknown", "winter")]
    [InlineData("manual", "unknown")]
    [InlineData(null, "winter")]
    [InlineData("automatic", null)]
    public async Task InvalidConfigurationDoesNotChangePublicSettings(string? mode, string? appearance)
    {
        using var admin = await fixture.CreateAuthorizedClientAsync();
        var before = await admin.GetFromJsonAsync<NoraConfiguration>(PublicSettings);
        using var save = await admin.PutAsJsonAsync(AdminSettings, Winter with { AppearanceMode = mode, SelectedAppearance = appearance });
        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
        Assert.Equal(before, await admin.GetFromJsonAsync<NoraConfiguration>(PublicSettings));
    }
}
