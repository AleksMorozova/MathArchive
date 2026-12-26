namespace MathArchive.Domain.AiUsage;

public sealed class AiUsageRecord
{
    private AiUsageRecord() { }

    public AiUsageRecord(DateTimeOffset startedAt, string operation, string model, AiRequestStatus status,
        long durationMilliseconds, int? inputTokens, int? outputTokens, int? totalTokens,
        int? httpStatusCode, string? requestId, string? errorType, decimal? estimatedCostUsd, string? adminId)
    {
        Id = Guid.NewGuid();
        StartedAt = startedAt.ToUniversalTime();
        Operation = operation;
        Model = model;
        Status = status;
        DurationMilliseconds = durationMilliseconds;
        InputTokens = inputTokens;
        OutputTokens = outputTokens;
        TotalTokens = totalTokens;
        HttpStatusCode = httpStatusCode;
        RequestId = requestId;
        ErrorType = errorType;
        EstimatedCostUsd = estimatedCostUsd;
        AdminId = adminId;
    }

    public Guid Id { get; private set; }
    public DateTimeOffset StartedAt { get; private set; }
    public string Operation { get; private set; } = string.Empty;
    public string Model { get; private set; } = string.Empty;
    public AiRequestStatus Status { get; private set; }
    public int? InputTokens { get; private set; }
    public int? OutputTokens { get; private set; }
    public int? TotalTokens { get; private set; }
    public long DurationMilliseconds { get; private set; }
    public int? HttpStatusCode { get; private set; }
    public string? RequestId { get; private set; }
    public string? ErrorType { get; private set; }
    public decimal? EstimatedCostUsd { get; private set; }
    public string? AdminId { get; private set; }

    public string? Provider { get; private set; }
    public string? ProviderRequestId { get; private set; }
    public string? ReturnedModel { get; private set; }
    public int? AttemptNumber { get; private set; }
    public Guid? MaterialId { get; private set; }
    public DateTimeOffset? DispatchedAt { get; private set; }
    public DateTimeOffset? CompletedAt { get; private set; }
    public decimal? ReservationUsd { get; private set; }
    public DateOnly? ReservationDay { get; private set; }
    public decimal? InputRateUsd { get; private set; }
    public decimal? OutputRateUsd { get; private set; }
    public string? PricingQuoteJson { get; private set; }
    public string? PricingResultJson { get; private set; }

    public void PrepareOpenAi(Guid? materialId, int attemptNumber, decimal? reservation, decimal? inputRate, decimal? outputRate, string? pricingQuoteJson = null)
    {
        if (Status != AiRequestStatus.Prepared || Provider is not null)
            throw new InvalidOperationException("Only a new prepared operation can receive attempt metadata.");

        Provider = "OpenAI";
        MaterialId = materialId;
        AttemptNumber = attemptNumber;
        ReservationUsd = reservation;
        ReservationDay = reservation.HasValue ? DateOnly.FromDateTime(StartedAt.UtcDateTime) : null;
        InputRateUsd = inputRate;
        OutputRateUsd = outputRate;
        PricingQuoteJson = pricingQuoteJson;
    }

    public long? ProviderDurationMs { get; private set; }
    public string? RepeatReason { get; private set; }
    public string? LateEvidenceJson { get; private set; }
    public string? LateEvidenceAmendmentJson { get; private set; }
    public string? LateEvidenceConflictJson { get; private set; }
    public string? PendingCompletionJson { get; private set; }
    public DateTimeOffset? PendingCompletionRetryAt { get; private set; }
    public Guid? SettlementEvidenceId { get; private set; }
    public string? LegacyEstimateJson { get; private set; }
    public string? LateAdjustmentJson { get; private set; }
    public decimal? LateAdjustmentUsd { get; private set; }

    public void DescribeRepeat(string reason)
    {
        if (Status != AiRequestStatus.Prepared) throw new InvalidOperationException("Repeat metadata must precede dispatch.");
        RepeatReason = reason;
    }

    public string? BudgetScope { get; private set; }
    public string? BudgetResolutionAction { get; private set; }
    public string? BudgetResolutionJson { get; private set; }
    public decimal? BudgetAdjustmentUsd { get; private set; }

    public void AllocateBudget(string scope)
    {
        if (Status != AiRequestStatus.Prepared || BudgetScope is not null)
            throw new InvalidOperationException("Budget allocation must be made once before dispatch.");
        BudgetScope = scope;
    }

}
