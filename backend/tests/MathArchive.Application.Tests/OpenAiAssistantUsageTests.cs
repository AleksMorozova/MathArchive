using System.Net;
using MathArchive.Application.Ai;
using MathArchive.Application.Assistant;
using MathArchive.Infrastructure.Assistant;
using Microsoft.Extensions.Options;

namespace MathArchive.Application.Tests;

public sealed class OpenAiAssistantUsageTests
{
    [Fact]
    public async Task Incomplete_response_preserves_usage_and_provider_identifiers()
    {
        using var http = Client("""
            {"status":"incomplete","model":"model-snapshot","usage":{"input_tokens":15,"output_tokens":4,"total_tokens":19}}
            """);
        var provider = new OpenAiAssistantProvider(http, Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var error = await Assert.ThrowsAsync<AssistantException>(() => provider.GenerateAsync("model", "", "question", 40, default));
        Assert.Equal("IncompleteResponse", error.Category);
        Assert.Equal(new ObservedAiUsage(15, 4, 19, "test-request", "model-snapshot", 200), error.Usage);
    }

    [Fact]
    public async Task Truncated_json_preserves_response_correlation_without_inventing_counters()
    {
        using var http = Client("{");
        var provider = new OpenAiAssistantProvider(http, Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var error = await Assert.ThrowsAsync<AssistantException>(() => provider.GenerateAsync("model", "", "question", 40, default));
        Assert.Equal("InvalidResponse", error.Category);
        Assert.Equal(new ObservedAiUsage(null, null, ProviderRequestId: "test-request", HttpStatus: 200), error.Usage);
    }

    [Theory]
    [InlineData("""{"input_tokens":0,"output_tokens":0}""", 0, 0)]
    [InlineData("""{"input_tokens":"not-a-count","output_tokens":-1}""", null, -1)]
    [InlineData("""{"input_tokens":7}""", 7, null)]
    [InlineData("null", null, null)]
    public async Task Valid_output_preserves_zero_and_leaves_unavailable_counters_null(string usage, int? input, int? output)
    {
        using var http = Client($$"""
            {"status":"completed","output":[{"content":[{"type":"output_text","text":"answer"}]}],"usage":{{usage}}}
            """);
        var provider = new OpenAiAssistantProvider(http, Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var result = await provider.GenerateAsync("model", "", "question", 40, default);
        Assert.Equal("answer", result.Text);
        Assert.Equal(input, result.InputTokens);
        Assert.Equal(output, result.OutputTokens);
    }

    [Fact]
    public async Task Extracts_reported_response_dimensions_and_rejects_unknown_billing_counters()
    {
        using var http = Client("""
            {"model":"gpt-4o-mini","service_tier":"default","output":[{"content":[{"type":"output_text","text":"answer"}]}],
             "usage":{"input_tokens":2000,"input_tokens_details":{"cached_tokens":1500,"cache_write_tokens":0,"unknown_billable_tokens":2},
             "output_tokens":500,"output_tokens_details":{"reasoning_tokens":200},"total_tokens":2500}}
            """);
        var provider = new OpenAiAssistantProvider(http, Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var result = await provider.GenerateAsync("gpt-4o-mini", "", "question", 500, default);
        Assert.Equal(1500, result.Usage!.Details!.CachedInput);
        Assert.Equal(200, result.Usage.Details.Reasoning);
        Assert.True(result.Usage.Details.Unsupported);
    }

    [Fact]
    public async Task Embedding_uses_prompt_tokens_and_preserves_returned_model()
    {
        using var http = Client("""
            {"object":"list","model":"text-embedding-3-small","data":[{"object":"embedding","index":0,"embedding":[1,0]}],
            "usage":{"prompt_tokens":5,"total_tokens":5}}
            """);
        var provider = new OpenAiAssistantProvider(http, Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var result = await provider.EmbedAsync("text-embedding-3-small", "question", default);
        Assert.Equal(new ObservedAiUsage(5, 0, 5, "test-request", "text-embedding-3-small", 200), result.Usage);
    }

    [Fact]
    public async Task Image_edits_keep_modality_breakdown()
    {
        using var http = Client("""
            {"model":"gpt-image-2","data":[{"b64_json":"iVBORw0KGgo="}],
            "usage":{"input_tokens":1000,"input_tokens_details":{"text_tokens":200,"image_tokens":800},
            "output_tokens":800,"output_tokens_details":{"image_tokens":800,"text_tokens":0},"total_tokens":1800}}
            """);
        var provider = new MathArchive.Infrastructure.Ai.OpenAiImagePosterClient(http,
            Options.Create(new OpenAiOptions { ApiKey = "fake" }));
        var image = new MathArchive.Application.Files.UploadedFile(new MemoryStream([1]), "test.png", "image/png", 1);
        var result = await provider.TransformAsync(image, default);
        Assert.Equal("gpt-image-2", result.ReturnedModel);
        Assert.Equal(new OpenAiTokenDetails(TextInput: 200, ImageInput: 800, TextOutput: 0, ImageOutput: 800), result.Details);
    }

    private static HttpClient Client(string json) => new(new ResponseHandler(json))
    {
        BaseAddress = new Uri("https://example.test/")
    };

    private sealed class ResponseHandler(string json) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) };
            response.Headers.Add("x-request-id", "test-request");
            return Task.FromResult(response);
        }
    }
}
