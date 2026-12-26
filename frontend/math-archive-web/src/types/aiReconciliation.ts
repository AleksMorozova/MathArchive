export type ImportState = 'Ready' | 'Revision' | 'Duplicate' | 'Overlap' | 'Invalid';
export type ComparisonStatus = 'AwaitingProviderData' | 'Matched' | 'WithinTolerance' | 'DiscrepancyDetected' | 'IncompleteCoverage' | 'NotComparable';
export type ReviewState = 'Unreviewed' | 'Reviewed' | 'Resolved';

export interface ReconciliationScope {
  organization: string | null;
  project: string | null;
  from: string | null;
  toExclusive: string | null;
  absoluteToleranceUsd: number;
  relativeTolerancePercent: number;
}

export interface BillingSummary {
  provider: string;
  organization: string;
  project: string | null;
  from: string;
  toExclusive: string;
  currency: string;
  sourceReference: string;
  complete: boolean;
  amount: number;
  models: string[];
  operations: string[];
}

export interface ImportPreview {
  state: ImportState;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  issues: { row: number | null; code: string }[];
  checksum: string | null;
  sourceChecksum: string | null;
  currentRevisionId: string | null;
  reportId: string | null;
  report: BillingSummary | null;
}

export interface BillingImport {
  id: string;
  supersedes: string | null;
  active: boolean;
  importedAt: string;
  actor: string;
  checksum: string;
  sourceChecksum: string;
  summary: BillingSummary;
  rowCount: number;
}

export interface BillingEvidence {
  import: BillingImport;
  rows: {
    day: string; lineItem: string; model: string | null; operation: string | null;
    amount: number; quantity: number | null; unit: string | null;
  }[];
}

export interface ReconciliationQuery {
  from: string;
  toExclusive: string;
  organization: string;
  project: string | null;
  provider: string;
  model: string | null;
  operation: string | null;
}

export type ReconciliationFilter = Partial<ReconciliationQuery> & { status?: ComparisonStatus; page?: number };

export interface ReconciliationResult {
  status: ComparisonStatus;
  local: {
    knownUsd: number | null; operations: number; unknown: number; missingUsage: number; unresolved: number;
    legacy: number; activeReservationUsd: number; unresolvedReservationUsd: number; administrativeDeltaUsd: number;
    missingTariff: number; unpricedWithUsage: number;
  } | null;
  external: { currency: string; amount: number }[];
  signedDifferenceUsd: number | null;
  absoluteDifferenceUsd: number | null;
  relativeDifferencePercent: number | null;
  coveragePercent: number | null;
  coveredDays: number;
  requestedDays: number;
  absoluteToleranceUsd: number;
  relativeTolerancePercent: number;
  signals: string[];
  reportIds: string[];
}

export interface ReconciliationRun {
  id: string;
  createdAt: string;
  actor: string;
  query: ReconciliationQuery;
  result: ReconciliationResult;
  reviewState: ReviewState;
}

export interface ReconciliationReview {
  id: string;
  createdAt: string;
  actor: string;
  previous: ReviewState;
  state: ReviewState;
  cause: string;
  confirmed: boolean;
  reason: string;
  evidence: string | null;
}

export interface ReviewCommand {
  previousReviewId: string | null;
  state: ReviewState;
  cause: string;
  confirmed: boolean;
  reason: string;
  evidence: string | null;
}

export interface ReconciliationDetail {
  run: ReconciliationRun;
  reviews: ReconciliationReview[];
}

