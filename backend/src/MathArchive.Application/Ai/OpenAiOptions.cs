namespace MathArchive.Application.Ai;

public sealed class OpenAiOptions
{
    public string ApiKey { get; set; } = string.Empty;
    public string Model { get; set; } = string.Empty;
    public int AnalysisTimeoutSeconds { get; set; } = 60;
    public int MaximumPagesToAnalyze { get; set; } = 3;
    public string ImageModel { get; set; } = "gpt-image-2";
    public string ImageQuality { get; set; } = "medium";
    public string ImageSize { get; set; } = "1024x1536";
    public int ImageTimeoutSeconds { get; set; } = 180;
    public long MaximumImageUploadBytes { get; set; } = 10 * 1024 * 1024;
    public decimal MonthlyWarningLimitUsd { get; set; } = 5m;
    public bool BlockRequestsWhenLimitReached { get; set; }
    public int TelemetryRetentionDays { get; set; } = 365;
    public AiBudgetEnvelope? MaterialBudgetEnvelope { get; set; }
    public AiBudgetEnvelope? PosterBudgetEnvelope { get; set; }
    public OpenAiTariff[] Tariffs { get; set; } = [];
    public Dictionary<string, string> ModelAliases { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, OpenAiModelPricing> Pricing { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class OpenAiModelPricing
{
    public decimal InputPerMillionTokensUsd { get; set; }
    public decimal OutputPerMillionTokensUsd { get; set; }
    public decimal? CachedInputPerMillionTokensUsd { get; set; }
}

public sealed class AiBudgetEnvelope
{
    public int InputTokens { get; set; }
    public int OutputTokens { get; set; }
    public bool IsValid() => InputTokens is > 0 and <= 2_000_000 && OutputTokens is > 0 and <= 1_000_000;
}
