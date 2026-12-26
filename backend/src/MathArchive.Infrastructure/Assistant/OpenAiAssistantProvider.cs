using MathArchive.Infrastructure.Ai;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using Microsoft.Extensions.Options;

namespace MathArchive.Infrastructure.Assistant;

public sealed class OpenAiAssistantProvider(HttpClient http, IOptions<OpenAiOptions> options) : IAssistantProvider, IEmbeddingService, IRagVisionProvider
{
    public async Task<ProviderResult> GenerateAsync(string model, string instructions, string input, int maxOutputTokens, CancellationToken ct)
    {
        using var response = await SendAsync("responses", new { model, instructions, input, max_output_tokens = maxOutputTokens, store = false }, ct);
        return await ReadGenerationAsync(response, ct);
    }
    public async Task<ProviderResult> ExtractAsync(string model, string instructions, IReadOnlyList<VisionInput> inputs, int maxOutputTokens, CancellationToken ct)
    {
        var content = inputs.Select(x => x.ContentType == "application/pdf"
            ? (object)new { type = "input_file", file_data = $"data:application/pdf;base64,{Convert.ToBase64String(x.Content)}", filename = "material.pdf" }
            : new { type = "input_image", image_url = $"data:{x.ContentType};base64,{Convert.ToBase64String(x.Content)}", detail = "high" }).ToArray();
        using var response = await SendAsync("responses", new { model, instructions, input = new[] { new { role = "user", content } }, max_output_tokens = maxOutputTokens, store = false }, ct);
        return await ReadGenerationAsync(response, ct);
    }
    private static async Task<ProviderResult> ReadGenerationAsync(HttpResponseMessage response, CancellationToken ct)
    {
        using var json = await OpenAiObservedUsage.ReadDocumentAsync(response,
            (_, observed) => new AssistantException("InvalidResponse", "Не вдалося отримати коректну відповідь.")
                { Usage = observed }, ct);
        var root = json.RootElement;
        var usage = OpenAiObservedUsage.Read(root, response);
        try
        {
            if (root.TryGetProperty("status", out var status) && status.GetString() != "completed")
                throw new AssistantException("IncompleteResponse", "Не вдалося завершити відповідь. Спробуй коротше запитання.") { Usage = usage };
            var text = string.Concat(root.GetProperty("output").EnumerateArray()
                .Where(x => x.TryGetProperty("content", out _)).SelectMany(x => x.GetProperty("content").EnumerateArray())
                .Where(x => x.GetProperty("type").GetString() == "output_text").Select(x => x.GetProperty("text").GetString()));
            if (string.IsNullOrWhiteSpace(text))
                throw new AssistantException("EmptyResponse", "Помічник не зміг відповісти.") { Usage = usage };
            return new(text, usage.Input, usage.Output, usage);
        }
        catch (Exception ex) when (ex is InvalidOperationException or KeyNotFoundException)
        {
            throw new AssistantException("InvalidResponse", "Не вдалося отримати коректну відповідь.") { Usage = usage };
        }
    }

    public async Task<EmbeddingResult> EmbedAsync(string model, string text, CancellationToken ct)
    {
        using var response = await SendAsync("embeddings", new { model, input = text, encoding_format = "float" }, ct);
        using var json = await OpenAiObservedUsage.ReadDocumentAsync(response,
            (_, observed) => new AssistantException("InvalidResponse", "Не вдалося отримати коректну відповідь.")
                { Usage = observed }, ct);
        var root = json.RootElement;
        var usage = OpenAiObservedUsage.Read(root, response, OpenAiOperation.Embeddings);
        try
        {
            var vector = root.GetProperty("data")[0].GetProperty("embedding").EnumerateArray().Select(x => x.GetSingle()).ToArray();
            if (vector.Length > 0 && vector.All(float.IsFinite) && vector.Any(x => x != 0))
                return new(vector, usage.Input, usage);
        }
        catch (Exception ex) when (ex is InvalidOperationException or KeyNotFoundException or IndexOutOfRangeException or FormatException)
        {
            // Preserve any provider counters on an unusable vector response.
        }
        throw new AssistantException("InvalidEmbedding", "Пошук тимчасово недоступний.") { Usage = usage };
    }

    private async Task<HttpResponseMessage> SendAsync(string path, object body, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(options.Value.ApiKey)) throw new AssistantException("NotConfigured", "AI-помічник ще налаштовується.");
        using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", options.Value.ApiKey);
        var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!response.IsSuccessStatusCode)
        {
            var status = (int)response.StatusCode;
            var usage = new ObservedAiUsage(null, null, ProviderRequestId: OpenAiObservedUsage.RequestId(response), HttpStatus: status);
            response.Dispose();
            throw new AssistantException(status == 429 ? "ProviderLimit" : "ProviderFailure",
                "AI-помічник зараз недоступний. Спробуй пізніше.", status == 429 ? 429 : 503) { Usage = usage };
        }
        return response;
    }
}
