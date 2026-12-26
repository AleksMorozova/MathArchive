using MathArchive.Domain.AiUsage;

namespace MathArchive.Application.Ai;

public enum AiBudgetScope { Global, Assistant, Indexing, MaterialAnalysis, Poster }
public enum AiBudgetPeriod { Daily, Monthly }
public enum AiBudgetMode { Disabled, Soft, Hard }
public enum AiBudgetResolutionAction { CancelUndispatched = 1, VerifiedNoCharge, VerifiedUsage, AcceptUncertainty }

public sealed record AiBudgetPolicy(AiBudgetScope Scope, AiBudgetPeriod Period, AiBudgetMode Mode, decimal LimitUsd);

public sealed class AiBudgetSettings
{
    public AiBudgetPolicy[] Policies { get; set; } = [];
    public int[] WarningThresholds { get; set; } = [50, 75, 90, 100];
    public int OutstandingWarningPercent { get; set; } = 50;
    public int StaleMinutes { get; set; } = 15;

    public bool IsValid() => Policies is { Length: <= 10 } && WarningThresholds is { Length: <= 10 } &&
        Policies.All(p => p is not null && Enum.IsDefined(p.Scope) && Enum.IsDefined(p.Period) &&
            Enum.IsDefined(p.Mode) && p.LimitUsd is >= 0 and <= 100_000m && decimal.Round(p.LimitUsd, 8) == p.LimitUsd) &&
        Policies.Select(p => (p.Scope, p.Period)).Distinct().Count() == Policies.Length &&
        WarningThresholds.All(p => p is >= 1 and <= 100) && WarningThresholds.Distinct().Count() == WarningThresholds.Length &&
        OutstandingWarningPercent is >= 1 and <= 100 && StaleMinutes is >= 15 and <= 1440;

    public IEnumerable<AiBudgetPolicy> Applicable(AiBudgetScope scope) =>
        Policies.Where(p => p.Mode != AiBudgetMode.Disabled && (p.Scope == AiBudgetScope.Global || p.Scope == scope));

    public static AiBudgetScope ScopeFor(string operation) => operation switch
    {
        "IndexEmbedding" or "IndexVision" => AiBudgetScope.Indexing,
        "MaterialAnalysis" => AiBudgetScope.MaterialAnalysis,
        "ImagePosterTransformation" => AiBudgetScope.Poster,
        _ => AiBudgetScope.Assistant
    };

    public static DateOnly UtcDay(DateTimeOffset value) => DateOnly.FromDateTime(value.UtcDateTime);
    public static DateOnly Month(DateOnly day) => new(day.Year, day.Month, 1);
}

public sealed record AiBudgetTotals(decimal CalculatedUsd, decimal ActiveUsd, decimal UnresolvedUsd,
    decimal VerifiedAdjustmentUsd, decimal AdjustmentDeltaUsd, decimal UnattributedUsd, int Unpriced, int Overruns)
{
    public decimal LegacyOverlapUsd { get; init; }
    public decimal LegacyCurrentEstimateUsd { get; init; }
    public decimal CommittedUsd => CalculatedUsd + ActiveUsd + UnresolvedUsd + VerifiedAdjustmentUsd + UnattributedUsd;
}

public sealed record AiBudgetView(AiBudgetPolicy Policy, DateOnly From, DateOnly To, AiBudgetTotals Totals,
    decimal? AvailableUsd, int? WarningPercent, bool Exhausted, bool OutstandingWarning)
{
    public bool LimitReached => Policy.Mode != AiBudgetMode.Disabled && Totals.CommittedUsd >= Policy.LimitUsd;

    public static AiBudgetView Create(AiBudgetPolicy policy, DateOnly from, DateOnly to, AiBudgetTotals totals,
        AiBudgetSettings settings)
    {
        var enabled = policy.Mode != AiBudgetMode.Disabled;
        var utilization = policy.LimitUsd > 0 ? totals.CommittedUsd * 100 / policy.LimitUsd : 100;
        var threshold = enabled
            ? settings.WarningThresholds.Where(p => p <= utilization).Select(p => (int?)p).Max() : null;
        return new(policy, from, to, totals, enabled ? Math.Max(0, policy.LimitUsd - totals.CommittedUsd) : null,
            threshold, policy.Mode == AiBudgetMode.Hard && totals.CommittedUsd >= policy.LimitUsd,
            enabled && totals.ActiveUsd + totals.UnresolvedUsd + totals.UnattributedUsd > 0 &&
            (totals.ActiveUsd + totals.UnresolvedUsd + totals.UnattributedUsd) * 100 >= policy.LimitUsd * settings.OutstandingWarningPercent);
    }
}

public sealed record AiBudgetCommitment(Guid Id, string? RequestId, string Operation, string Model,
    decimal? ReservedUsd, AiBudgetScope? Scope, DateTimeOffset CreatedAt, DateTimeOffset? DispatchedAt,
    DateTimeOffset? CompletedAt, AiRequestStatus Status, string? ProviderRequestId, string? ReturnedModel, string? Error,
    AiBudgetResolutionAction? ResolutionAction, string? ResolutionJson, string? LateEvidenceJson = null, string? LateAdjustmentJson = null,
    string? LateEvidenceAmendmentJson = null, string? LateEvidenceConflictJson = null, string? PendingCompletionJson = null,
    DateTimeOffset? PendingCompletionRetryAt = null);

public sealed record AiBudgetResolutionInput(AiBudgetResolutionAction Action, string Reason, string? Evidence,
    ObservedAiUsage? VerifiedUsage = null)
{
    public bool IsValid() => Enum.IsDefined(Action) && !string.IsNullOrWhiteSpace(Reason) && Reason.Trim().Length <= 500 &&
        Evidence?.Length is not > 500 &&
        (Action is not (AiBudgetResolutionAction.VerifiedNoCharge or AiBudgetResolutionAction.VerifiedUsage) ||
            !string.IsNullOrWhiteSpace(Evidence)) &&
        (Action == AiBudgetResolutionAction.VerifiedUsage ? VerifiedUsage is not null : VerifiedUsage is null);
}

public sealed record AiLateAdjustmentInput(string Reason, string Evidence)
{
    public bool IsValid() => !string.IsNullOrWhiteSpace(Reason) && Reason.Trim().Length <= 500 &&
        !string.IsNullOrWhiteSpace(Evidence) && Evidence.Trim().Length <= 500;
}

public interface IAiBudgetRepository
{
    Task<IReadOnlyList<AiBudgetView>> BudgetViewsAsync(DateOnly day, AiBudgetSettings settings, DateTimeOffset now, CancellationToken ct);
    Task<IReadOnlyList<AiBudgetCommitment>> CommitmentsAsync(int page, bool resolved, CancellationToken ct);
    Task<bool> ApplyLateAdjustmentAsync(Guid id, AiLateAdjustmentInput input, string admin, DateTimeOffset now, CancellationToken ct);
    Task<bool> ResolveAsync(Guid id, AiBudgetResolutionInput input, string admin, DateTimeOffset now,
        AiBudgetSettings settings, CancellationToken ct);
}
