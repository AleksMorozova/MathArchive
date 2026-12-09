namespace MathArchive.Domain.Nora;

public sealed class NoraSettings
{
    public int Id { get; init; } = 1;
    public bool IsEnabled { get; set; } = true;
    public string AppearanceMode { get; set; } = "automatic";
    public string SelectedAppearance { get; set; } = "default";
    public bool SeasonalEffectsEnabled { get; set; } = true;
    public string BehaviorMode { get; set; } = "calm";
    public bool AutonomousExploration { get; set; } = true;
    public bool HoverReaction { get; set; } = true;
    public bool SearchReaction { get; set; } = true;
    public bool DownloadReaction { get; set; } = true;
    public bool IdleSleep { get; set; } = true;
    public bool RecentMaterialsHint { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
}
