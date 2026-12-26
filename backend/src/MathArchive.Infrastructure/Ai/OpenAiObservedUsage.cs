using System.Text.Json;
using MathArchive.Application.Ai;

namespace MathArchive.Infrastructure.Ai;

internal static class OpenAiObservedUsage
{
    public static ObservedAiUsage Read(JsonElement root, HttpResponseMessage response,
        OpenAiOperation operation = OpenAiOperation.Responses)
    {
        var usage = Property(root, "usage");
        var invalid = false;
        var unsupported = false;
        int? Count(JsonElement parent, string name)
        {
            var token = Property(parent, name);
            if (token.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null) return null;
            if (token.ValueKind == JsonValueKind.Number && token.TryGetInt32(out var count))
            {
                invalid |= count < 0;
                return count;
            }
            invalid = true;
            return null;
        }

        var input = Count(usage, operation == OpenAiOperation.Embeddings ? "prompt_tokens" : "input_tokens");
        var output = operation == OpenAiOperation.Embeddings ? (input.HasValue ? 0 : null) : Count(usage, "output_tokens");
        var total = Count(usage, "total_tokens");
        var inputDetails = Property(usage, "input_tokens_details");
        var outputDetails = Property(usage, "output_tokens_details");
        invalid |= inputDetails.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null or JsonValueKind.Undefined) ||
            outputDetails.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null or JsonValueKind.Undefined);
        var tier = Property(root, "service_tier");
        var serviceTier = tier.ValueKind == JsonValueKind.String ? tier.GetString() : null;
        unsupported |= serviceTier is not (null or "default" or "auto" or "standard") ||
            Property(root, "svg_usage").ValueKind == JsonValueKind.Object ||
            ExtraCounters(usage, "prompt_tokens", "input_tokens", "output_tokens", "total_tokens", "input_tokens_details", "output_tokens_details");
        OpenAiTokenDetails details;
        if (operation == OpenAiOperation.ImageEdits)
        {
            var cached = Count(inputDetails, "cached_tokens");
            details = new(CachedInput: cached,
                TextInput: Count(inputDetails, "text_tokens"), ImageInput: Count(inputDetails, "image_tokens"),
                TextOutput: Count(outputDetails, "text_tokens"), ImageOutput: Count(outputDetails, "image_tokens"));
            unsupported |= ExtraCounters(inputDetails, "text_tokens", "image_tokens") ||
                ExtraCounters(outputDetails, "text_tokens", "image_tokens");
        }
        else
        {
            details = new(CachedInput: Count(inputDetails, "cached_tokens"),
                Reasoning: Count(outputDetails, "reasoning_tokens"), CacheWrite: Count(inputDetails, "cache_write_tokens"));
            unsupported |= ExtraCounters(inputDetails, "cached_tokens", "cache_write_tokens", "cache_write_tokens_details") ||
                ExtraCounters(outputDetails, "reasoning_tokens") ||
                ExtraCounters(Property(inputDetails, "cache_write_tokens_details")) ||
                (operation == OpenAiOperation.Embeddings && ExtraCounters(usage, "prompt_tokens", "total_tokens"));
        }
        details = details with { Invalid = invalid, Unsupported = unsupported, ServiceTier = serviceTier };
        var model = Property(root, "model");
        return new(input, output, total, RequestId(response),
            model.ValueKind == JsonValueKind.String ? model.GetString() : null, (int)response.StatusCode,
            details == new OpenAiTokenDetails() ? null : details);
    }

    private static JsonElement Property(JsonElement owner, string name) =>
        owner.ValueKind == JsonValueKind.Object && owner.TryGetProperty(name, out var property) ? property : default;

    private static bool ExtraCounters(JsonElement details, params string[] supported) =>
        details.ValueKind == JsonValueKind.Object && details.EnumerateObject().Any(p => !supported.Contains(p.Name) &&
            (p.Value.ValueKind == JsonValueKind.Number && (!p.Value.TryGetInt32(out var count) || count != 0) ||
             p.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array));

    public static async Task<JsonDocument> ReadDocumentAsync(HttpResponseMessage response,
        Func<JsonException, ObservedAiUsage, Exception> malformedResponse, CancellationToken ct)
    {
        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        try { return await JsonDocument.ParseAsync(stream, cancellationToken: ct); }
        catch (JsonException ex)
        {
            throw malformedResponse(ex, new(null, null, ProviderRequestId: RequestId(response), HttpStatus: (int)response.StatusCode));
        }
    }

    public static string? RequestId(HttpResponseMessage response) =>
        response.Headers.TryGetValues("x-request-id", out var values) ? values.FirstOrDefault() : null;
}
