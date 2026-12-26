using System.Text.Json;
using System.Text.Json.Serialization;
using MathArchive.Application.Common;
using MathArchive.Domain.AiUsage;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace MathArchive.Application.Ai;

public interface IAiAttemptRepository
{
    Task<bool> PrepareAsync(AiUsageRecord attempt, decimal? dailyLimit, CancellationToken ct);
    Task<bool> MarkDispatchedAsync(Guid id, DateTimeOffset at, CancellationToken ct);
    Task<bool> FinalizeAsync(Guid id, AiAttemptCompletion completion, CancellationToken ct);
    Task<bool> PersistCompletionAsync(Guid id, AiAttemptCompletion completion);
}

public sealed record ObservedAiUsage(int? Input, int? Output, int? Total = null,
    string? ProviderRequestId = null, string? ReturnedModel = null, int? HttpStatus = null, OpenAiTokenDetails? Details = null);

public sealed record AiAttemptCompletion(AiRequestStatus Status, DateTimeOffset CompletedAt, long DurationMs,
    ObservedAiUsage Usage, decimal? CalculatedCost, string? Error, string? PricingResultJson = null, long? ProviderDurationMs = null,
    Guid? EvidenceId = null);

public sealed class AiAttemptAccounting(IAiAttemptRepository repository, IOpenAiUsageCostCalculator calculator,
    IClock clock, ILogger<AiAttemptAccounting> logger, IOptions<OpenAiOptions>? options = null)
{
    internal static readonly JsonSerializerOptions PricingJson = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    public AiPriceQuote Quote(string operation, string model, int? upperInput = null, int? upperOutput = null)
    {
        using var timing = AiTelemetry.Measure("pricing", operation);
        var now = clock.UtcNow;
        var tariff = calculator.Resolve(model, OpenAiOperations.For(operation), now);
        var reserved = upperInput is int input && upperOutput is int output
            ? OpenAiUsageCostCalculator.Reserve(tariff, input, output) : null;
        return new(now, tariff, reserved, upperInput, upperOutput);
    }

    public async Task<AiUsageRecord?> StartAsync(string operation, string model, string? requestId, string? adminId,
        Guid? materialId, int attemptNumber, AiPriceQuote? quote, decimal? dailyLimit, CancellationToken ct, string? repeatReason = null)
    {
        var budgetScope = AiBudgetSettings.ScopeFor(operation);
        var envelope = budgetScope switch
        {
            AiBudgetScope.MaterialAnalysis => options?.Value.MaterialBudgetEnvelope,
            AiBudgetScope.Poster => options?.Value.PosterBudgetEnvelope,
            _ => null
        };
        quote ??= envelope?.IsValid() == true
            ? Quote(operation, model, envelope.InputTokens, envelope.OutputTokens) : Quote(operation, model);
        var row = new AiUsageRecord(quote.At, operation, model, AiRequestStatus.Prepared, 0,
            null, null, null, null, requestId, null, null, adminId);
        row.PrepareOpenAi(materialId, attemptNumber, quote.ReservedUsd, quote.Tariff?.Input, quote.Tariff?.Output,
            JsonSerializer.Serialize(quote, PricingJson));
        row.AllocateBudget(budgetScope.ToString());
        if (repeatReason is not null) row.DescribeRepeat(repeatReason);
        if (!await repository.PrepareAsync(row, dailyLimit, ct))
        {
            if (dailyLimit is null) throw new AiLimitExceededException(monthly: false);
            return null;
        }
        if (!await repository.MarkDispatchedAsync(row.Id, clock.UtcNow, ct))
            throw new InvalidOperationException("AI attempt could not transition to dispatched.");
        return row;
    }

    public static AiPriceResult? PriceResolution(AiUsageRecord row, ObservedAiUsage observed)
    {
        if (row.PricingQuoteJson is null) return null;
        var quote = JsonSerializer.Deserialize<AiPriceQuote>(row.PricingQuoteJson, PricingJson);
        var tariff = quote?.Tariff;
        if (tariff is null) return null;
        if (row.ReturnedModel is not null && observed.ReturnedModel is not null &&
            !string.Equals(row.ReturnedModel, observed.ReturnedModel, StringComparison.OrdinalIgnoreCase)) return null;
        var returned = row.ReturnedModel ?? observed.ReturnedModel;
        if (returned is not null && !string.Equals(returned, tariff.Model, StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(returned, row.Model, StringComparison.OrdinalIgnoreCase))
        {
            // An alternate tariff is usable only if it was captured for this known provider response.
            if (row.ReturnedModel is null || row.PricingResultJson is null) return null;
            using var snapshot = JsonDocument.Parse(row.PricingResultJson);
            tariff = snapshot.RootElement.GetProperty("result").GetProperty("tariff")
                .Deserialize<OpenAiTariff>(PricingJson);
            if (tariff is null) return null;
        }
        return OpenAiUsageCostCalculator.PriceObserved(tariff, OpenAiOperations.For(row.Operation), observed);
    }

    public async Task<decimal?> FinishAsync(AiUsageRecord row, AiRequestStatus status, ObservedAiUsage? usage, string? error, long? providerDurationMs = null)
    {
        var observed = usage ?? new(null, null);
        var now = clock.UtcNow;
        try
        {
            var quote = JsonSerializer.Deserialize<AiPriceQuote>(row.PricingQuoteJson!, PricingJson)!;
            AiPriceResult result;
            using (AiTelemetry.Measure("calculation", row.Operation, row.Id))
                result = calculator.Price(quote, OpenAiOperations.For(row.Operation), row.Model, observed);
            if (result.ExceededReservation) AiTelemetry.Event("reservation_overrun", row.Operation);
            // Keep the original invalid counts in the pricing detail, while aggregate counters remain nonnegative.
            var counts = observed with
            {
                Input = observed.Input is >= 0 ? observed.Input : null,
                Output = observed.Output is >= 0 ? observed.Output : null,
                Total = observed.Total is >= 0 ? observed.Total : null
            };
            var pricing = JsonSerializer.Serialize(new { observed, result }, PricingJson);
            var completion = new AiAttemptCompletion(status, now,
                Math.Max(0, (long)(now - row.StartedAt).TotalMilliseconds), counts, result.CostUsd, error, pricing,
                providerDurationMs, Guid.NewGuid());
            return await repository.PersistCompletionAsync(row.Id, completion) ? result.CostUsd : null;
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Could not finalize AI attempt {AttemptId}", row.Id);
            return null;
        }
    }
}
