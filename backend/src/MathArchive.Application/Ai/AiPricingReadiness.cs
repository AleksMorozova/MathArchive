using MathArchive.Application.Assistant;

namespace MathArchive.Application.Ai;

public sealed record AiPricingReadiness(string Stage, string Model, string Status, string? Version);

public static class OpenAiPricingReadiness
{
    public static IReadOnlyList<AiPricingReadiness> Check(AssistantOptions settings, OpenAiOptions config,
        IOpenAiUsageCostCalculator pricing, DateTimeOffset at)
    {
        AiPricingReadiness For(string stage, string configured, bool enabled)
        {
            var model = string.IsNullOrWhiteSpace(configured) ? config.Model : configured;
            var tariff = pricing.Resolve(model, OpenAiOperations.For(stage), at);
            var supported = stage != "IndexVision" || PaidAiService.SupportsVision(model);
            var status = !enabled ? "Disabled" : !supported ? "UnsupportedModel" :
                tariff is null ? "MissingTariff" :
                tariff.Operation == OpenAiOperation.Responses && tariff.CachedInput is null ? "StandardOnly" : "Ready";
            return new(stage, model, status, tariff?.Version);
        }

        return new[]
        {
            For("RouterAgent", settings.RouterModel, settings.Enabled && settings.LlmRouterEnabled),
            For("TutorAgent", settings.TutorModel, settings.Enabled && settings.TutorEnabled),
            For("ExerciseAgent", settings.ExerciseModel, settings.Enabled && settings.ExerciseEnabled),
            For("VerifierAgent", settings.VerifierModel, settings.Enabled && settings.VerifierEnabled),
            For("Embedding", settings.EmbeddingModel, settings.Enabled && settings.RagEnabled),
            For("IndexEmbedding", settings.EmbeddingModel, settings.RagEnabled),
            For("IndexVision", settings.VisionModel, settings.RagEnabled),
            For("MaterialAnalysis", config.Model, true),
            For("ImagePosterTransformation", config.ImageModel, true)
        };
    }
}
