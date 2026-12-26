namespace MathArchive.Application.Ai;

public interface IAiReconciliationStore
{
    Task<AiImportPreview> PreviewAsync(AiParsedBilling parsed, CancellationToken ct);
    Task<AiImportPreview> ImportAsync(AiParsedBilling parsed, AiImportConfirmation confirmation, string actor, CancellationToken ct);
    Task<AiImportedReport[]> ReportsAsync(AiReconciliationListQuery query, CancellationToken ct);
    Task<AiBillingEvidence?> EvidenceAsync(Guid id, CancellationToken ct);
    Task<AiReconciliationRun> RunAsync(AiReconciliationQuery query, AiReconciliationOptions options, string actor, CancellationToken ct);
    Task<AiReconciliationRun[]> RunsAsync(AiReconciliationListQuery query, CancellationToken ct);
    Task<AiReconciliationDetail?> DetailAsync(Guid id, CancellationToken ct);
    Task<AiReconciliationReview> ReviewAsync(Guid id, AiReviewCommand command, string actor, CancellationToken ct);
}

