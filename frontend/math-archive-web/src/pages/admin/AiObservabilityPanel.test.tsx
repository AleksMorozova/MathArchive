import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getAiObservation } from '../../api/aiApi';
import type { OperationAnalysis } from '../../types/aiObservation';
import type { AiUsageItem } from '../../types/ai';
import { AiObservabilityPanel } from './AiObservabilityPanel';
import { ExecutionTimeline } from './AiRequestObservation';

vi.mock('../../api/aiApi', () => ({ getAiObservation: vi.fn() }));

it('passes the selected API range and displays cost coverage, latency, unknown cache eligibility and warnings', async () => {
  const row: OperationAnalysis = {
    operation: 'TutorAgent', model: null, attempts: 3, dispatched: 2, succeeded: 1, failed: 1, cancelled: 0, timedOut: 0,
    unresolved: 1, missingUsage: 1, unpriced: 1, priced: 1, pricedDispatched: 1, cost: .001, averagePricedDispatchUsd: .001,
    failedCost: null, cancelledCost: null, repeatedCost: null, dispatchCoverage: .5, input: 100, output: 50, repeats: 0,
    latencySamples: 2, p50Ms: 100, p95Ms: 180, p99Ms: 190,
    comparableReservations: 1, reserved: .002, settled: .001, reservationRatio: 2, released: .001, overruns: 0,
    overrunAmount: null, errorP50Usd: .001, errorP95Usd: .001, cacheSamples: 1, cacheHits: 1, cachedInput: 20,
    inputWithCacheDetails: 100, reportedCachedRatio: .2, cacheSavings: .0001, cachedOperationCost: .001,
    cacheCounterfactualUsd: .0011, lateEvidence: 0, conflictingEvidence: 0
  };
  const filters = { from: '2026-08-01T00:00:00Z', to: '2026-08-02T00:00:00Z', operation: 'TutorAgent' };
  vi.mocked(getAiObservation).mockResolvedValue({
    ...filters, rangeLimited: false, totals: row, operations: [row], models: [],
    warnings: ['MissingUsage'], runtimeLatency: [{ stage: 'budget_lock', count: 12, p50Ms: 100, p95Ms: null, p99Ms: null }],
    budgetGaugeStale: true, budgetGaugeSampledAt: '2026-08-01T00:00:00Z'
  });
  render(<QueryClientProvider client={new QueryClient()}><AiObservabilityPanel filters={filters} /></QueryClientProvider>);
  expect(await screen.findByText('Є завершені операції без повних даних про токени')).toBeInTheDocument();
  expect(getAiObservation).toHaveBeenCalledWith(filters, expect.any(AbortSignal));
  expect(screen.getAllByText(/Покриття.*50/).length).toBeGreaterThan(0);
  expect(screen.getByText(/P50.*100.*P95.*180/)).toBeInTheDocument();
  expect(screen.getByText(/придатних для кешування: —/)).toBeInTheDocument();
  expect(screen.getByText(/Наближені перцентилі показують верхні межі інтервалів/)).toBeInTheDocument();
  expect(screen.getByText(/Дані застаріли/)).toBeInTheDocument();
  expect(screen.getByText(/P95 — · P99 — · n=12/)).toBeInTheDocument();
});

it('labels overlapping branches and shows request wall time independently', () => {
  const at = '2026-08-01T00:00:00.000Z';
  const make = (id: string, operation: string, dispatchedAt: string): AiUsageItem => ({
    id, operation, startedAt: dispatchedAt, dispatchedAt, model: 'example', status: 'Succeeded', inputTokens: 10,
    outputTokens: 2, totalTokens: 12, durationMilliseconds: 400, providerDurationMs: 400, estimatedCostUsd: .001
  });
  render(<ExecutionTimeline request={{
    id: 'one', createdAt: at, queryPreview: '', query: '', answer: '', sourcesJson: '[]', grade: null,
    intent: 'Mixed', status: 'Succeeded', inputTokens: 20, outputTokens: 4, costUsd: .002, durationMs: 500,
    retries: 0, retrievedChunks: 0, deliveryOutcome: 'ResponseCompleted',
    executionsJson: JSON.stringify([{ AttemptId: 'one', IsParallel: true }, { AttemptId: 'two', IsParallel: true }]),
    pricingAttempts: [make('one', 'TutorAgent', '2026-08-01T00:00:00.010Z'),
      make('two', 'ExerciseAgent', '2026-08-01T00:00:00.030Z')]
  }} />);
  expect(screen.getAllByText(/паралельна гілка/)).toHaveLength(2);
  expect(screen.getByText(/HTTP-відповідь завершено.*500/)).toBeInTheDocument();
});
