export interface Timing {
  latencySamples: number; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null;
}
export interface OperationAnalysis extends Timing {
  operation: string | null; model: string | null; attempts: number; dispatched: number;
  succeeded: number; failed: number; cancelled: number; timedOut: number; unresolved: number;
  missingUsage: number; unpriced: number; priced: number; pricedDispatched: number;
  cost: number | null; averagePricedDispatchUsd: number | null; failedCost: number | null; cancelledCost: number | null; repeatedCost: number | null;
  dispatchCoverage: number | null; input: number | null; output: number | null; repeats: number;
  comparableReservations: number; reserved: number | null; settled: number | null; reservationRatio: number | null;
  released: number | null; overruns: number; overrunAmount: number | null; errorP50Usd: number | null; errorP95Usd: number | null;
  cacheSamples: number; cacheHits: number; cachedInput: number | null; inputWithCacheDetails: number | null;
  reportedCachedRatio: number | null; cacheSavings: number | null; cachedOperationCost: number | null;
  cacheCounterfactualUsd: number | null; lateEvidence: number; conflictingEvidence: number;
}
export interface OperationalAnalysis {
  from: string; to: string; rangeLimited: boolean; totals: OperationAnalysis;
  operations: OperationAnalysis[]; models: OperationAnalysis[]; warnings: string[];
  runtimeLatency: (Omit<Timing, 'latencySamples'> & { stage: string; count: number; lastObservedAt?: string | null })[];
  runtimeSampledAt?: string;
  budgetGaugeSampledAt?: string | null;
  budgetGaugeStale?: boolean;
  indexReuse?: { indexRuns: number; reusedEmbeddings: number | null; reusedExtraction: number | null;
    newEmbeddingAttempts: number; ocrAttempts: number; cost: number | null; retryCost: number | null } | null;
}
export interface RequestEconomics extends Timing {
  admitted: number; completed: number; delivered: number; notSent: number; abandoned: number; deliveryUnknown: number;
  pricedAttempts: number; dispatchedAttempts: number; workloadCost: number | null; completedCost: number | null;
  deliveredCost: number | null; failedCost: number | null; abandonedCost: number | null; notSentCost: number | null;
  regenerationCost: number | null; verificationCost: number | null; averageCompletedUsd: number | null;
  averageDeliveredUsd: number | null; workloadPerDeliveredUsd: number | null;
}
