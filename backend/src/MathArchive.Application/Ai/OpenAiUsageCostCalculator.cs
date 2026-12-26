using Microsoft.Extensions.Options;

namespace MathArchive.Application.Ai;

public sealed partial class OpenAiUsageCostCalculator(IOptions<OpenAiOptions> options) : IOpenAiUsageCostCalculator
{
    public OpenAiModelPricing? GetPricing(string model) =>
        string.IsNullOrWhiteSpace(model) ? null : options.Value.Pricing
            .FirstOrDefault(entry => string.Equals(entry.Key.Trim(), model.Trim(), StringComparison.OrdinalIgnoreCase)).Value;

    public decimal? Calculate(string model, int? inputTokens, int? outputTokens) =>
        Calculate(GetPricing(model), inputTokens, outputTokens);

    public static decimal? Calculate(OpenAiModelPricing? pricing, int? inputTokens, int? outputTokens)
    {
        if (inputTokens is null or < 0 || outputTokens is null or < 0 ||
            pricing is null || pricing.InputPerMillionTokensUsd <= 0 ||
            pricing.OutputPerMillionTokensUsd < 0 || (outputTokens > 0 && pricing.OutputPerMillionTokensUsd == 0))
            return null;

        return decimal.Round(
            inputTokens.Value / 1_000_000m * pricing.InputPerMillionTokensUsd +
            outputTokens.Value / 1_000_000m * pricing.OutputPerMillionTokensUsd, 8);
    }
}
