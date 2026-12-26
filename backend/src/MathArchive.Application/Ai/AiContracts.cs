using MathArchive.Application.Common;
using MathArchive.Application.Files;
using MathArchive.Domain.AiUsage;

namespace MathArchive.Application.Ai;

public sealed record FieldConfidence(decimal? Title, decimal? Grade, decimal? Topic, decimal? Type);
public sealed record MaterialAnalysisResult(string? Title, int? Grade, string? Topic, string? DocumentType,
    string? Description, FieldConfidence Confidence, bool RequiresReview);
public sealed record OpenAiAnalysisResult(string? Title, string? Grade, string? Topic, string? Type,
    string? Description, FieldConfidence Confidence, int? InputTokens, int? OutputTokens, int? TotalTokens,
    int? HttpStatusCode, string? RequestId, string? ReturnedModel = null, OpenAiTokenDetails? Details = null);

public interface IOpenAiMaterialClient
{
    Task<OpenAiAnalysisResult> AnalyzeAsync(UploadedFile file, IReadOnlyList<string> documentTypes,
        CancellationToken cancellationToken);
}

public sealed record AiUsageSummary(int RequestsForPeriod, int Succeeded, int Failed,
    long InputTokens, long OutputTokens, long TotalTokens, decimal? EstimatedCostUsd,
    decimal? AverageDurationMilliseconds, decimal? MonthlyWarningLimitUsd, int LimitUsagePercent,
    bool LimitReached, bool IsBlocked)
{
    public bool LegacyPrecheckEnabled { get; init; }
    public AiUsageBreakdown? Breakdown { get; init; }
    public AiAccountingTotals? Accounting { get; init; }
}
public sealed record AiUsageBucket(string Label, int Requests, decimal? EstimatedCostUsd);
public sealed record AiUsageBreakdown(IReadOnlyList<AiUsageBucket> DaysUtc, IReadOnlyList<AiUsageBucket> Operations,
    IReadOnlyList<AiUsageBucket> Models);
public sealed record AiUsageItem(Guid Id, DateTimeOffset StartedAt, string Operation, string Model,
    AiRequestStatus Status, int? InputTokens, int? OutputTokens, int? TotalTokens,
    long DurationMilliseconds, decimal? EstimatedCostUsd)
{
    public string? Provider { get; init; }
    public string? ReturnedModel { get; init; }
    public string? ProviderRequestId { get; init; }
    public string? ParentRequestId { get; init; }
    public decimal? ReservedUsd { get; init; }
    public string CostStatus { get; init; } = "Legacy";
    public bool Unresolved { get; init; }
    public long? ProviderDurationMs { get; init; }
    public DateTimeOffset? DispatchedAt { get; init; }
    public int? AttemptNumber { get; init; }
    public string? RepeatReason { get; init; }
    public string? LateEvidenceJson { get; init; }
    public string? LateEvidenceAmendmentJson { get; init; }
    public string? LateEvidenceConflictJson { get; init; }
    public string? PendingCompletionJson { get; init; }
    public DateTimeOffset? PendingCompletionRetryAt { get; init; }
    public string? LegacyEstimateJson { get; init; }
    public string? LateAdjustmentJson { get; init; }
    public string? BudgetResolutionAction { get; init; }
    public decimal? BudgetAdjustmentUsd { get; init; }
    public string? PricingQuoteJson { get; init; }
    public string? PricingResultJson { get; init; }
}
public sealed record AiUsageQuery(DateTimeOffset? From, DateTimeOffset? To, AiRequestStatus? Status,
    string? Model, string? Operation, int Page = 1, int PageSize = 20, string? RequestId = null, Guid? IndexedMaterialId = null);

public interface IAiUsageRepository
{
    Task<AiUsageSummaryData> GetSummaryAsync(AiUsageQuery query, CancellationToken cancellationToken);
    Task<AiUsageBreakdown> GetBreakdownAsync(AiUsageQuery query, CancellationToken cancellationToken);
    Task<PagedResult<AiUsageItem>> GetHistoryAsync(AiUsageQuery query, CancellationToken cancellationToken);
    Task<AiCostRecalculationResult> RecalculateMissingCostsAsync(IOpenAiUsageCostCalculator calculator, CancellationToken cancellationToken);
}

public sealed record AiCostRecalculationResult(int Updated, int Skipped);

public sealed record AiUsageSummaryData(int Requests, int Succeeded, int Failed,
    long InputTokens, long OutputTokens, long TotalTokens, decimal? EstimatedCostUsd,
    decimal? AverageDurationMilliseconds)
{
    public AiAccountingTotals? Accounting { get; init; }
}

public sealed record AiAccountingTotals(int Attempts, int Calculated, decimal? CalculatedUsd,
    decimal HeldReservationUsd, int Pending, int Unresolved, int MissingUsage, int Unpriced, int Legacy);

public interface IOpenAiUsageCostCalculator
{
    OpenAiModelPricing? GetPricing(string model);
    OpenAiTariff? Resolve(string model, OpenAiOperation operation, DateTimeOffset at);
    AiPriceResult Price(AiPriceQuote quote, OpenAiOperation operation, string requestedModel, ObservedAiUsage usage);
    decimal? Calculate(string model, int? inputTokens, int? outputTokens);
}

public sealed class MaterialAnalysisException(string message, string errorType, int statusCode = 502,
    int? upstreamStatusCode = null, string? requestId = null, Exception? inner = null)
    : Exception(message, inner)
{
    public ObservedAiUsage? Usage { get; init; }
    public string ErrorType { get; } = errorType;
    public int StatusCode { get; } = statusCode;
    public int? UpstreamStatusCode { get; } = upstreamStatusCode;
    public string? RequestId { get; } = requestId;
}

public sealed class AiLimitExceededException(bool monthly = true) : Exception("The AI spending policy did not admit this operation.")
{
    public bool Monthly { get; } = monthly;
}
