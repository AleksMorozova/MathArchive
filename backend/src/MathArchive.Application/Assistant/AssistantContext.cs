using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using MathArchive.Application.Ai;
using MathArchive.Domain.AiUsage;
using Microsoft.Extensions.Options;

namespace MathArchive.Application.Assistant;

public sealed class AssistantContext(AssistantQuery query, AssistantOptions settings, Guid requestId)
{
    private readonly object gate = new();
    private int agents, llmCalls, inputTokens, attempts;
    public int NextAttempt() => Interlocked.Increment(ref attempts);
    public Guid? MaterialId { get; init; }
    public CancellationToken CallerCancellation { get; init; }
    private decimal reservedCost;
    public AssistantQuery Query { get; } = query;
    public AssistantOptions Settings { get; } = settings;
    public Guid RequestId { get; } = requestId;
    public AssistantIntent Intent { get; set; }
    public IReadOnlyList<RetrievedChunk> Chunks { get; set; } = [];
    public ConcurrentQueue<AgentExecution> Executions { get; } = new();
    public ConcurrentDictionary<DateTimeOffset, bool> VerificationResults { get; } = new();
    public string Draft { get; set; } = "";
    public bool Parallel { get; set; }
    public bool IsIndexing { get; init; }
    public int Retries { get; set; }
    public string? IndexRepeatReason { get; init; }
    public void AgentCall()
    {
        lock (gate) if (++agents > Settings.MaxAgentCalls) throw Budget();
    }
    public void PaidCall(int input, decimal cost, bool isLlm)
    {
        lock (gate)
        {
            if ((isLlm && llmCalls + 1 > Settings.MaxLlmCalls) || inputTokens + input > Settings.MaxInputTokens ||
                reservedCost + cost > Settings.MaxRequestCostUsd) throw Budget();
            if (isLlm) llmCalls++;
            inputTokens += input;
            reservedCost += cost;
        }
    }
    public static AssistantException Budget() => new("RequestBudget", "Ліміт цього запиту вичерпано. Спробуй коротше запитання.", 429);
}

public sealed class PaidAiService(IAssistantStore store, IAssistantProvider provider, IEmbeddingService embeddings,
    IOptions<OpenAiOptions> openAi, AiAttemptAccounting accounting, IRagVisionProvider? vision = null)
{
    public string Model(string configured) => string.IsNullOrWhiteSpace(configured) ? openAi.Value.Model : configured;
    public static bool SupportsVision(string model) => System.Text.RegularExpressions.Regex.IsMatch(model,
        @"^(gpt-4o(-mini)?|gpt-4\.1(-mini|-nano)?)(-\d{4}-\d{2}-\d{2})?$");

    public Task<ProviderResult> ExtractAsync(AssistantContext context, IReadOnlyList<VisionInput> inputs, CancellationToken ct)
    {
        var model = Model(context.Settings.VisionModel);
        // These image-capable model families have bounded high-detail image tokenization.
        // Fail closed for unreviewed families rather than under-reserving their image cost.
        if (!SupportsVision(model))
            throw new AssistantException("VisionModelUnsupported", "Для OCR налаштуй модель gpt-4o або gpt-4.1 з тарифами.");
        if (vision is null) throw new AssistantException("NotConfigured", "OCR ще налаштовується.");
        var upperInput = checked(inputs.Sum(x => x.Units) * 65536 + inputs.Sum(x => x.TextUpperTokens) +
            Encoding.UTF8.GetByteCount(RagExtractionPrompt.Instructions) + 2048);
        return RunAsync(context, "IndexVision", model, upperInput, 4000, true,
            () => vision.ExtractAsync(model, RagExtractionPrompt.Instructions, inputs, 4000, ct), ct);
    }
    public async Task<ProviderResult> GenerateAsync(AssistantContext context, string agent, string configuredModel,
        string instructions, string input, CancellationToken ct)
    {
        var model = Model(configuredModel);
        // UTF-8 byte count is a conservative token upper bound, plus message envelope overhead.
        var upperInput = Encoding.UTF8.GetByteCount(instructions + input) + 256;
        var result = await RunAsync(context, agent, model, upperInput, context.Settings.MaxOutputTokens, true,
            async () =>
            {
                var generated = await provider.GenerateAsync(model, instructions, input, context.Settings.MaxOutputTokens, ct);
                if (generated.Text.Length > context.Settings.MaxOutputTokens * 16)
                    throw new AssistantException("InvalidResponse", "Не вдалося отримати коректну відповідь.")
                    { Usage = generated.Usage ?? new(generated.InputTokens, generated.OutputTokens) };
                return generated;
            }, ct);
        return result;
    }
    public async Task<float[]> EmbedAsync(AssistantContext context, string text, CancellationToken ct)
    {
        if (Encoding.UTF8.GetByteCount(text) > 8000) throw AssistantContext.Budget();
        var result = await RunAsync(context, "Embedding", context.Settings.EmbeddingModel,
            Encoding.UTF8.GetByteCount(text) + 32, 0, false, async () =>
            {
                var embedding = await embeddings.EmbedAsync(context.Settings.EmbeddingModel, text, ct);
                return new ProviderResult(System.Text.Json.JsonSerializer.Serialize(embedding.Vector), embedding.InputTokens, embedding.InputTokens.HasValue ? 0 : null, embedding.Usage);
            }, ct);
        return System.Text.Json.JsonSerializer.Deserialize<float[]>(result.Text)!;
    }
    private async Task<ProviderResult> RunAsync(AssistantContext context, string agent, string model, int upperInput,
        int upperOutput, bool llm, Func<Task<ProviderResult>> call, CancellationToken ct)
    {
        using var timing = AiTelemetry.Measure("agent", agent, context.RequestId);
        var latest = await store.GetSettingsAsync(ct);
        if (context.IsIndexing ? !latest.RagEnabled : !latest.Enabled)
            throw new AssistantException("Disabled", "AI або індексацію тимчасово вимкнено.");
        if ((agent == "TutorAgent" && !latest.TutorEnabled) || (agent == "ExerciseAgent" && !latest.ExerciseEnabled) ||
            (agent == "VerifierAgent" && !latest.VerifierEnabled) || (agent == "RouterAgent" && !latest.LlmRouterEnabled) ||
            ((agent == "Embedding" || agent == "IndexVision") && !latest.RagEnabled))
            throw new AssistantException("AgentDisabled", "Ця можливість тимчасово вимкнена.");
        var operation = context.IsIndexing && agent == "Embedding" ? "IndexEmbedding" : agent;
        var quote = accounting.Quote(operation, model, upperInput, upperOutput);
        if (quote.ReservedUsd is null) AiTelemetry.Event("missing_pricing", operation);
        var maximum = quote.ReservedUsd ??
            throw new AssistantException("PricingUnavailable", "AI-помічник ще налаштовується. Скористайся матеріалами сайту.");
        context.PaidCall(upperInput, maximum, llm);
        var attempt = await accounting.StartAsync(operation, model, context.RequestId.ToString(), null,
            context.MaterialId ?? context.Query.MaterialId, context.NextAttempt(), quote, latest.DailyBudgetUsd, ct,
            context.IsIndexing ? context.IndexRepeatReason : context.Retries > 0 ? "VerificationRegeneration" : null)
            ?? throw new AssistantException("DailyBudget", "Ліміт AI вичерпано. Спробуй пізніше або відкрий навчальні матеріали.", 429);
        var timer = Stopwatch.StartNew();
        ObservedAiUsage? usage = null;
        var status = AiRequestStatus.Failed;
        string? error = null;
        try
        {
            using var providerTiming = AiTelemetry.Measure("provider", operation, attempt.Id);
            var result = await call();
            usage = result.Usage ?? new(result.InputTokens, result.OutputTokens);
            status = AiRequestStatus.Succeeded;
            return result;
        }
        catch (AssistantException ex)
        {
            error = ex.Category;
            usage = ex.Usage;
            throw;
        }
        catch (OperationCanceledException)
        {
            status = context.CallerCancellation.IsCancellationRequested ? AiRequestStatus.Cancelled : AiRequestStatus.TimedOut;
            error = "CancelledOrTimeout";
            throw;
        }
        catch
        {
            error = "ProviderFailure";
            throw;
        }
        finally
        {
            var providerMs = timer.ElapsedMilliseconds;
            var cost = await accounting.FinishAsync(attempt, status, usage, error, providerMs);
            context.Executions.Enqueue(new(operation, attempt.StartedAt, timer.ElapsedMilliseconds,
                status == AiRequestStatus.Succeeded, model, usage?.Input is >= 0 ? usage.Input : null, usage?.Output is >= 0 ? usage.Output : null, cost,
                context.Parallel, error, attempt.Id));
        }
    }
}
