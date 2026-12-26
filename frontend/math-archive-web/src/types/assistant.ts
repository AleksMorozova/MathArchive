import type { RequestEconomics } from './aiObservation';
import type { BudgetSettings } from './aiBudget';
import type { AiAccountingTotals, AiPricingReadiness, AiUsageItem } from './ai';

export interface AssistantSettings {
  spending?: BudgetSettings;
  enabled: boolean; ragEnabled: boolean; tutorEnabled: boolean; exerciseEnabled: boolean;
  verifierEnabled: boolean; generalKnowledgeFallback: boolean; llmRouterEnabled: boolean;
  tutorModel: string; exerciseModel: string; verifierModel: string; routerModel: string; embeddingModel: string; visionModel: string;
  topK: number; minimumRelevance: number; chunkCharacters: number; chunkOverlapCharacters: number;
  maxDocumentCharacters: number; maxPromptLength: number; maxInputTokens: number; maxOutputTokens: number;
  maxAgentCalls: number; maxLlmCalls: number; maxRetries: number; timeoutSeconds: number;
  maxRequestCostUsd: number; dailyBudgetUsd: number; requestsPerIdentityPerMinute: number;
  globalRequestsPerMinute: number; maxConcurrentRequests: number; retentionDays: number;
}
export interface AssistantSource { materialId: string; title: string; grade: number | null; topic: string; url: string }
export interface AssistantAnswer { requestId: string; answer: string; sources: AssistantSource[]; generalKnowledge: boolean }
export interface AgentStatistics { agentName: string; calls: number; failures: number; inputTokens: number; outputTokens: number; costUsd: number; averageDurationMs: number }
export interface AssistantStatistics {
  accounting?: AiAccountingTotals;
  economics?: RequestEconomics;
  requests: number; succeeded: number; failed: number; rateLimited: number; budgetRejected: number;
  inputTokens: number; outputTokens: number; costUsd: number; averageDurationMs: number; llmCalls: number;
  daysUtc?: { label: string; requests: number; costUsd: number }[];
  ragSearches: number; activeUsers: number; retries: number; retrievedChunks: number; agents: AgentStatistics[]; peakConcurrency?: number; intents?: { label: string; requests: number }[]; topics?: { label: string; requests: number }[]; hoursUtc?: { label: string; requests: number }[];
}
export interface AssistantRequestItem { id: string; createdAt: string; queryPreview: string; grade: number | null; intent: string; status: string; inputTokens: number; outputTokens: number; costUsd: number; durationMs: number }
export interface AssistantRequestDetail extends AssistantRequestItem { pricingAttempts?: AiUsageItem[]; deliveryOutcome?: string | null; query: string; answer: string; executionsJson: string; sourcesJson: string; retries: number; retrievedChunks: number }
export interface RagMaterial { materialId: string; title: string; status: string; fileType: string; extractionMethod: string; extractionStatus: string; extractedAt: string | null; extractionError: string | null; visionEligible: boolean; accountingReview?: boolean }
export interface RagDistribution { fileType: string; total: number; nativeExtracted: number; indexed: number; needsText: number; needsReview: number; failed: number; pending: number; visionCandidates: number }
export interface RagText { pricingAttempts?: AiUsageItem[]; text: string; approvedText: string | null; extractedText: string | null; originalExtractionMethod: string | null; extractionMethod: string | null; extractionStatus: string | null; extractedAt: string | null; extractionError: string | null }
export interface RagStatus { accounting?: AiAccountingTotals; indexedMaterials: number; totalChunks: number; failedMaterials: number; lastIndexingTime: string | null; lastFullReindex: string | null; embedding: { calls: number; tokens: number; costUsd: number } | null; pending: RagMaterial[]; materials: RagMaterial[]; distribution: RagDistribution[]; totalMaterials: number; needsTextMaterials: number; needsReviewMaterials: number; pendingMaterials: number; visionCandidates: number }
export interface DailyBudget { budgetUsd: number; estimatedCommittedUsd: number; remainingUsd: number; exhausted: boolean; percentConsumed: number; dayBoundary: string; pricing?: AiPricingReadiness[] }
