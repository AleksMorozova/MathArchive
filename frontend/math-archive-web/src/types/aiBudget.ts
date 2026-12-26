export type BudgetScope = 'Global' | 'Assistant' | 'Indexing' | 'MaterialAnalysis' | 'Poster';
export type BudgetPeriod = 'Daily' | 'Monthly';
export type BudgetMode = 'Disabled' | 'Soft' | 'Hard';
export type BudgetAction = 'CancelUndispatched' | 'VerifiedNoCharge' | 'VerifiedUsage' | 'AcceptUncertainty';

export interface BudgetPolicy { scope: BudgetScope; period: BudgetPeriod; mode: BudgetMode; limitUsd: number }
export interface BudgetSettings {
  policies: BudgetPolicy[]; warningThresholds: number[]; outstandingWarningPercent: number; staleMinutes: number;
}
export interface BudgetView {
  policy: BudgetPolicy; from: string; to: string; availableUsd: number | null; warningPercent: number | null;
  exhausted: boolean; limitReached?: boolean; outstandingWarning: boolean;
  totals: { calculatedUsd: number; activeUsd: number; unresolvedUsd: number; verifiedAdjustmentUsd: number;
    adjustmentDeltaUsd: number; unattributedUsd: number; committedUsd: number; unpriced: number; overruns: number;
    legacyOverlapUsd?: number; legacyCurrentEstimateUsd?: number };
}
export interface BudgetOverview {
  day: string; asOf: string; thresholds: number[]; staleMinutes: number; scopes: BudgetView[];
  materialEnvelope: boolean; posterEnvelope: boolean;
}
export interface BudgetAttempt {
  id: string; requestId: string | null; operation: string; model: string; reservedUsd: number | null;
  scope: BudgetScope | null; createdAt: string; dispatchedAt: string | null; completedAt: string | null;
  status: string; providerRequestId: string | null; returnedModel: string | null; error: string | null;
  resolutionAction: BudgetAction | null; resolutionJson: string | null; lateEvidenceJson?: string | null; lateAdjustmentJson?: string | null;
  lateEvidenceAmendmentJson?: string | null; lateEvidenceConflictJson?: string | null; pendingCompletionJson?: string | null;
  pendingCompletionRetryAt?: string | null;
}
export interface BudgetAttempts { asOf: string; staleMinutes: number; items: BudgetAttempt[] }
export interface BudgetResolution {
  action: BudgetAction; reason: string; evidence: string | null;
  verifiedUsage?: { input: number; output: number; returnedModel?: string; details?: Record<string, number> };
}
