import type { BudgetAction } from './aiBudget';
import type { DocumentType, PagedResult } from './documents';

export interface FieldConfidence { title: number | null; grade: number | null; topic: number | null; type: number | null }
export interface MaterialAnalysisResult {
  title: string | null; grade: number | null; topic: string | null; documentType: DocumentType | null;
  description: string | null; confidence: FieldConfidence; requiresReview: boolean;
}
export type AiRequestStatus = 'Succeeded' | 'Failed' | 'TimedOut' | 'Cancelled' | 'Prepared' | 'Dispatched';
export interface AiUsageBucket { label: string; requests: number; estimatedCostUsd: number | null }
export interface AiAccountingTotals {
  attempts: number; calculated: number; calculatedUsd: number | null; heldReservationUsd: number;
  pending: number; unresolved: number; missingUsage: number; unpriced: number; legacy: number;
}
export interface AiUsageSummary {
  accounting?: AiAccountingTotals;
  breakdown?: { daysUtc: AiUsageBucket[]; operations: AiUsageBucket[]; models: AiUsageBucket[] };
  requestsForPeriod: number; succeeded: number; failed: number;
  inputTokens: number; outputTokens: number; totalTokens: number; estimatedCostUsd: number | null;
  averageDurationMilliseconds: number | null; monthlyWarningLimitUsd: number | null; limitUsagePercent: number;
  legacyPrecheckEnabled?: boolean;
  limitReached: boolean; isBlocked: boolean;
}
export interface AiUsageItem {
  id: string; startedAt: string; operation: string; model: string; status: AiRequestStatus;
  inputTokens: number | null; outputTokens: number | null; totalTokens: number | null;
  durationMilliseconds: number; estimatedCostUsd: number | null;
  provider?: string | null; returnedModel?: string | null; providerRequestId?: string | null;
  parentRequestId?: string | null; reservedUsd?: number | null; unresolved?: boolean; budgetResolutionAction?: BudgetAction | null; budgetAdjustmentUsd?: number | null;
  dispatchedAt?: string | null; attemptNumber?: number | null; providerDurationMs?: number | null; repeatReason?: string | null; lateEvidenceJson?: string | null; lateAdjustmentJson?: string | null;
  pricingQuoteJson?: string | null; pricingResultJson?: string | null;
  costStatus?: 'Legacy' | 'LegacyCurrentEstimate' | 'Calculated' | 'Pending' | 'MissingUsage' | 'Unpriced';
  legacyEstimateJson?: string | null;
  lateEvidenceAmendmentJson?: string | null; lateEvidenceConflictJson?: string | null; pendingCompletionJson?: string | null;
  pendingCompletionRetryAt?: string | null;
}
export interface AiUsageFilters { from?: string; to?: string; status?: string; model?: string; operation?: string; page: number; pageSize: number }
export type AiUsageHistory = PagedResult<AiUsageItem>;
export interface GeneratedPosterResult { image: Blob; fileName: string }
export interface AiMaterialDraftState {
  file: File;
  analysis: MaterialAnalysisResult;
  fromImageTransformation?: boolean;
}

export interface AiTariffSnapshot {
  model: string; version: string; operation: string; effectiveFrom: string | null; effectiveTo: string | null;
  input: number | null; cachedInput: number | null; output: number | null; imageInput: number | null; imageOutput: number | null;
}
export interface AiPricingSnapshot {
  observed: { input: number | null; output: number | null; details?: {
    cachedInput: number | null; reasoning: number | null; textInput: number | null;
    imageInput: number | null; textOutput: number | null; imageOutput: number | null;
  } | null };
  result: { status: string; tariff: AiTariffSnapshot | null; lines: {
    dimension: string; tokens: number; rate: number; unroundedUsd: number;
  }[]; costUsd: number | null; cacheSavingsUsd: number | null; exceededReservation: boolean };
}
export interface AiPricingReadiness { stage: string; model: string; status: string; version: string | null }
