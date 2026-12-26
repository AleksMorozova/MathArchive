namespace MathArchive.Application.Ai;

public enum OpenAiOperation { Responses = 1, Embeddings, ImageEdits }

public sealed record OpenAiTariff
{
    public string Provider { get; init; } = "OpenAI";
    public string Model { get; init; } = "";
    public OpenAiOperation Operation { get; init; }
    public string Version { get; init; } = "";
    public DateTimeOffset? EffectiveFrom { get; init; }
    public DateTimeOffset? EffectiveTo { get; init; }
    public string Currency { get; init; } = "USD";
    public string Unit { get; init; } = "PerMillionTokens";
    public decimal? Input { get; init; }
    public decimal? CachedInput { get; init; }
    public decimal? Output { get; init; }
    public decimal? ImageInput { get; init; }
    public decimal? ImageOutput { get; init; }
}

public sealed record OpenAiTokenDetails(int? CachedInput = null, int? Reasoning = null, int? TextInput = null,
    int? ImageInput = null, int? TextOutput = null, int? ImageOutput = null, int? CacheWrite = null,
    bool Invalid = false, bool Unsupported = false, string? ServiceTier = null);

public sealed record AiPriceLine(string Dimension, int Tokens, decimal Rate, decimal UnroundedUsd);
public sealed record AiPriceResult(string Status, OpenAiTariff? Tariff, OpenAiTokenDetails? Usage,
    IReadOnlyList<AiPriceLine> Lines, decimal? CostUsd = null, decimal? CacheSavingsUsd = null,
    bool ExceededReservation = false, string CalculationVersion = "USD-token-v1");
public sealed record AiPriceQuote(DateTimeOffset At, OpenAiTariff? Tariff, decimal? ReservedUsd,
    int? UpperInput = null, int? UpperOutput = null);

public static class OpenAiOperations
{
    public static OpenAiOperation For(string stage) => stage switch
    {
        "Embedding" or "IndexEmbedding" => OpenAiOperation.Embeddings,
        "ImagePosterTransformation" => OpenAiOperation.ImageEdits,
        _ => OpenAiOperation.Responses
    };
}
