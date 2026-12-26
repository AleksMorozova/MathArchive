import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { acceptLateAiEvidence, getAiBudgetAttempts, getAiBudgets, resolveAiBudgetAttempt } from '../../api/aiApi';
import type { BudgetAttempt, BudgetView } from '../../types/aiBudget';
import { AiBudgetPanel } from './AiBudgetPanel';

vi.mock('../../api/aiApi', () => ({ acceptLateAiEvidence: vi.fn(), getAiBudgetAttempts: vi.fn(), getAiBudgets: vi.fn(), resolveAiBudgetAttempt: vi.fn() }));

const view: BudgetView = {
  policy: { scope: 'Global', mode: 'Hard', period: 'Daily', limitUsd: 1 },
  from: '2026-01-01', to: '2026-01-02', availableUsd: 0, warningPercent: 100,
  exhausted: true, limitReached: true, outstandingWarning: true,
  totals: { calculatedUsd: 0.4, activeUsd: 0.2, unresolvedUsd: 0.4, committedUsd: 1,
    verifiedAdjustmentUsd: 0, adjustmentDeltaUsd: 0, unattributedUsd: 0, unpriced: 1, overruns: 2 }
};
const attempt: BudgetAttempt = {
  id: 'attempt-1', requestId: 'request-1', operation: 'TutorAgent', model: 'gpt-4o-mini',
  reservedUsd: 0.1, scope: 'Assistant', createdAt: '2026-01-01T00:05:00Z', dispatchedAt: '2026-01-01T00:05:01Z',
  completedAt: null, status: 'Dispatched', providerRequestId: null, returnedModel: null, error: null,
  resolutionAction: null, resolutionJson: null
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAiBudgets).mockResolvedValue({
    day: '2026-01-01', asOf: '2026-01-01T01:00:00Z', thresholds: [75, 100], staleMinutes: 15,
    scopes: [view, { ...view, policy: { scope: 'Global', mode: 'Soft', period: 'Monthly', limitUsd: 1 }, exhausted: false },
      { ...view, policy: { scope: 'Poster', mode: 'Disabled', period: 'Daily', limitUsd: 0 }, availableUsd: null,
        limitReached: false, exhausted: false, warningPercent: null }],
    materialEnvelope: false, posterEnvelope: false
  });
  vi.mocked(getAiBudgetAttempts).mockResolvedValue({ asOf: '2026-01-01T01:00:00Z', staleMinutes: 15, items: [attempt] });
  vi.mocked(resolveAiBudgetAttempt).mockResolvedValue(undefined);
});

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <AiBudgetPanel onChange={vi.fn()} onSave={vi.fn()} changed={false} saving={false} />
</QueryClientProvider>);

it('shows UTC periods, overrun counts and distinct soft, hard and disabled indicators', async () => {
  mount();
  expect(await screen.findByText('Ліміт вичерпано')).toBeInTheDocument();
  expect(screen.getByText('Досягнуто м’якого ліміту')).toBeInTheDocument();
  expect(screen.getByText('Усі операції · Місяць')).toBeInTheDocument();
  expect(screen.getByText('Постери · Доба')).toBeInTheDocument();
  expect(screen.getAllByText(/Перевищено резерв: 2/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Активний резерв.*Невизначено/).length).toBeGreaterThan(0);
  expect(screen.getByRole('progressbar', { name: 'Використано: Усі операції · Доба' })).toHaveAttribute('aria-valuenow', '100');
  expect(screen.queryByRole('progressbar', { name: 'Використано: Постери · Доба' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Дата бюджету (UTC)'), { target: { value: '2025-12-31' } });
  await waitFor(() => expect(getAiBudgets).toHaveBeenLastCalledWith('2025-12-31', expect.any(AbortSignal)));
});

it('requires a reason and submits one explicit resolution for a stale dispatch', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Опрацювати резерв' }));
  const confirm = screen.getByRole('button', { name: 'Підтвердити рішення' });
  expect(confirm).toBeDisabled();
  expect(screen.getByText(/Запит request-1/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: /Підстава/ }), { target: { value: 'Чекаємо на підтвердження провайдера' } });
  fireEvent.click(confirm);
  await waitFor(() => expect(resolveAiBudgetAttempt).toHaveBeenCalledWith('attempt-1', {
    action: 'AcceptUncertainty', reason: 'Чекаємо на підтвердження провайдера', evidence: null, verifiedUsage: undefined
  }));
  expect(resolveAiBudgetAttempt).toHaveBeenCalledTimes(1);
});

it('offers a distinct audited correction for priced evidence on a resolved attempt', async () => {
  vi.mocked(acceptLateAiEvidence).mockResolvedValue(undefined);
  vi.mocked(getAiBudgetAttempts).mockResolvedValue({
    asOf: '2026-01-01T01:00:00Z', staleMinutes: 15, items: [{
      ...attempt, resolutionAction: 'VerifiedNoCharge',
      lateEvidenceJson: JSON.stringify({
        observed: { input: 10, output: 20 }, completedAt: '2026-01-01T00:55:00Z',
        outcome: 'Succeeded', calculatedCost: .01, retained: 0, conflict: true
      })
    }]
  });
  mount();
  fireEvent.click(await screen.findByRole('switch', { name: 'Показати журнал рішень' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Врахувати пізні дані' }));
  expect(screen.getByText('Пізні дані суперечать бюджетному рішенню')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: /Підстава/ }), { target: { value: 'Звірено' } });
  expect(screen.getByRole('button', { name: 'Підтвердити рішення' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: /ідентифікатор доказу/ }), { target: { value: 'report-2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Підтвердити рішення' }));
  await waitFor(() => expect(acceptLateAiEvidence).toHaveBeenCalledWith('attempt-1', 'Звірено', 'report-2'));
  expect(resolveAiBudgetAttempt).not.toHaveBeenCalled();
});
