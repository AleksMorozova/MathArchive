using MathArchive.Domain.Nora;
using MathArchive.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace MathArchive.Api.Controllers;

[ApiController]
public sealed class NoraSettingsController(MathArchiveDbContext db) : ControllerBase
{
    [AllowAnonymous]
    [HttpGet("api/nora/settings")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<NoraConfiguration> Get(CancellationToken cancellationToken)
    {
        var settings = await db.Set<NoraSettings>().AsNoTracking().SingleAsync(row => row.Id == 1, cancellationToken);
        return ToConfiguration(settings);
    }

    [Authorize(Policy = "AdminOnly")]
    [HttpPut("api/admin/nora/settings")]
    public async Task<ActionResult<NoraConfiguration>> Update(UpdateNoraConfiguration request, CancellationToken cancellationToken)
    {
        if (request.AppearanceMode is not ("automatic" or "manual"))
            ModelState.AddModelError(nameof(request.AppearanceMode), "Виберіть режим зовнішнього вигляду маскота.");
        if (request.SelectedAppearance is not ("default" or "winter" or "christmas" or "spring" or "summer" or "autumn"))
            ModelState.AddModelError(nameof(request.SelectedAppearance), "Виберіть доступний образ маскота.");
        if (request.BehaviorMode is not (null or "calm" or "active"))
            ModelState.AddModelError(nameof(request.BehaviorMode), "Виберіть спокійний або активний режим поведінки маскота.");
        if (!ModelState.IsValid)
            return ValidationProblem(ModelState);

        var settings = await db.Set<NoraSettings>().SingleAsync(row => row.Id == 1, cancellationToken);
        settings.IsEnabled = request.IsEnabled;
        settings.AppearanceMode = request.AppearanceMode!;
        settings.SelectedAppearance = request.SelectedAppearance!;
        settings.SeasonalEffectsEnabled = request.SeasonalEffectsEnabled;
        settings.BehaviorMode = request.BehaviorMode ?? settings.BehaviorMode;
        settings.AutonomousExploration = request.AutonomousExploration ?? settings.AutonomousExploration;
        settings.HoverReaction = request.HoverReaction ?? settings.HoverReaction;
        settings.SearchReaction = request.SearchReaction ?? settings.SearchReaction;
        settings.DownloadReaction = request.DownloadReaction ?? settings.DownloadReaction;
        settings.IdleSleep = request.IdleSleep ?? settings.IdleSleep;
        settings.RecentMaterialsHint = request.RecentMaterialsHint ?? settings.RecentMaterialsHint;
        settings.UpdatedAt = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        await db.SaveChangesAsync(cancellationToken);
        return ToConfiguration(settings);
    }

    private static NoraConfiguration ToConfiguration(NoraSettings settings) => new(
        settings.IsEnabled, settings.AppearanceMode, settings.SelectedAppearance,
        settings.SeasonalEffectsEnabled, settings.UpdatedAt, settings.BehaviorMode,
        settings.AutonomousExploration, settings.HoverReaction, settings.SearchReaction,
        settings.DownloadReaction, settings.IdleSleep, settings.RecentMaterialsHint);
}

public sealed record UpdateNoraConfiguration(
    [property: System.Text.Json.Serialization.JsonRequired] bool IsEnabled,
    string? AppearanceMode,
    string? SelectedAppearance,
    [property: System.Text.Json.Serialization.JsonRequired] bool SeasonalEffectsEnabled,
    string? BehaviorMode = null,
    bool? AutonomousExploration = null, bool? HoverReaction = null, bool? SearchReaction = null,
    bool? DownloadReaction = null, bool? IdleSleep = null, bool? RecentMaterialsHint = null);

public sealed record NoraConfiguration(
    bool IsEnabled, string AppearanceMode, string SelectedAppearance,
    bool SeasonalEffectsEnabled, DateTimeOffset? UpdatedAt, string BehaviorMode,
    bool AutonomousExploration, bool HoverReaction, bool SearchReaction,
    bool DownloadReaction, bool IdleSleep, bool RecentMaterialsHint);
