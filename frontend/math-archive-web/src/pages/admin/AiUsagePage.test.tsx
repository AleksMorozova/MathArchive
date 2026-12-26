import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAiUsageHistory, getAiUsageSummary } from '../../api/aiApi';
import { analyticsBoundaries } from '../../utils/analyticsDates';
import { money } from './AiDashboard';
import { AiUsagePage, usageCsv } from './AiUsagePage';

vi.mock('../../api/aiApi', () => ({
  getAiUsageSummary: vi.fn(),
  getAiUsageHistory: vi.fn()
}));

const summary = {
  requestsForPeriod: 2,
  succeeded: 1,
  failed: 1,
  inputTokens: 6440,
  outputTokens: 442,
  totalTokens: 6882,
  estimatedCostUsd: 0.0009092,
  averageDurationMilliseconds: 250,
  monthlyWarningLimitUsd: 5,
  limitUsagePercent: 0,
  limitReached: false,
  isBlocked: false
};

const history = { items: [], page: 1, pageSize: 20, totalCount: 0, totalPages: 0 };

describe('AiUsagePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAiUsageSummary).mockResolvedValue(summary);
    vi.mocked(getAiUsageHistory).mockResolvedValue(history);
  });

  it('shows selected-period labels and preserves small cost values', async () => {
    renderPage();

    expect(await screen.findByText('Запитів за вибраний період')).toBeInTheDocument();
    expect(screen.getByText('Орієнтовна вартість за вибраний період')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent?.replace(/\s/g, ' ') === money(0.0009092).replace(/\s/g, ' '))).toBeInTheDocument();
    expect(screen.queryByText('Запитів за сьогодні')).not.toBeInTheDocument();
    expect(screen.queryByText('Запитів за місяць')).not.toBeInTheDocument();
  });

  it('labels legacy pre-checks separately from hard budgets', async () => {
    vi.mocked(getAiUsageSummary).mockResolvedValue({ ...summary, legacyPrecheckEnabled: true, limitUsagePercent: 100 });
    renderPage();
    expect(await screen.findByText(/діє неатомарна попередня перевірка/)).toBeInTheDocument();
    expect(screen.getByText(/Жорсткі обмеження задаються в бюджетах AI/)).toBeInTheDocument();
    expect(screen.queryByText('Місячний ліміт використання AI вичерпано.')).not.toBeInTheDocument();
  });

  it('shows and exports current-rate estimate provenance without labeling it as a historical tariff', async () => {
    const item = {
      id: 'legacy', startedAt: '2026-01-01T00:00:00Z', operation: 'MaterialAnalysis', model: 'test',
      status: 'Succeeded', durationMilliseconds: 40, estimatedCostUsd: .00014, inputTokens: 100, outputTokens: 20,
      totalTokens: 120, costStatus: 'LegacyCurrentEstimate',
      legacyEstimateJson: JSON.stringify({ estimatedAt: '2026-03-02T00:00:00Z',
        result: { tariff: { version: 'legacy-config', input: 1, output: 2 } } }),
    } as const;
    vi.mocked(getAiUsageHistory).mockResolvedValue({ ...history, items: [item], totalCount: 1, totalPages: 1 });
    renderPage();
    expect(await screen.findByText('Оцінка за поточним стандартним тарифом')).toBeInTheDocument();
    expect(screen.getByText(/Дата оцінки.*2026-03-02/)).toBeInTheDocument();
    expect(usageCsv([item])).toContain('"Оцінка за поточним стандартним тарифом"');
    expect(usageCsv([item])).toContain('"2026-03-02T00:00:00Z","1","2"');
  });

  it('uses the same inclusive date range and additional filters for summary and history', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Запитів за вибраний період');

    fireEvent.change(screen.getByLabelText('Від'), { target: { value: '2026-09-10' } });
    fireEvent.change(screen.getByLabelText('До'), { target: { value: '2026-09-11' } });
    await user.click(screen.getByLabelText('Статус'));
    await user.click(screen.getByRole('option', { name: 'Помилка' }));
    await user.type(screen.getByLabelText('Модель'), 'gpt-5.6-luna');
    await user.click(screen.getByLabelText('Операція'));
    await user.click(screen.getByRole('option', { name: 'Аналіз матеріалу' }));

    const range = analyticsBoundaries('2026-09-10', '2026-09-11')!;
    const aggregateFilters = {
      from: range.from,
      to: range.to,
      status: 'Failed',
      model: 'gpt-5.6-luna',
      operation: 'MaterialAnalysis'
    };
    await waitFor(() => expect(getAiUsageSummary).toHaveBeenLastCalledWith(
      aggregateFilters, expect.any(AbortSignal)
    ));
    expect(getAiUsageHistory).toHaveBeenLastCalledWith(
      { ...aggregateFilters, page: 1, pageSize: 20 }, expect.any(AbortSignal)
    );
  }, 10_000);

  it('shows an unpriced unknown model as not calculated without failing', async () => {
    vi.mocked(getAiUsageSummary).mockResolvedValue({ ...summary, estimatedCostUsd: null });
    vi.mocked(getAiUsageHistory).mockResolvedValue({
      ...history,
      items: [{
        id: 'usage-1', startedAt: '2026-09-11T12:00:00Z', operation: 'MaterialAnalysis',
        model: 'unknown-model', status: 'Succeeded', inputTokens: 10, outputTokens: 20,
        totalTokens: 30, durationMilliseconds: 100, estimatedCostUsd: null
      }],
      totalCount: 1,
      totalPages: 1
    });

    renderPage();

    expect(await screen.findByText('unknown-model')).toBeInTheDocument();
    expect(screen.getAllByText('Не розраховано')).toHaveLength(2);
  });
});

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><AiUsagePage /></QueryClientProvider>);
}

it('exports operation metadata and escapes spreadsheet formulas and quotes', () => {
  const csv = usageCsv([{ id: 'private-id', startedAt: '2026-09-11T12:00:00Z', operation: '=1+1',
    model: 'demo"model', status: 'Succeeded', inputTokens: 10, outputTokens: 20, totalTokens: 30,
    estimatedCostUsd: 0.00000001, durationMilliseconds: 500 }]);
  expect(csv).toContain('"' + "'=1+1" + '"');
  expect(csv).toContain('"demo""model"');
  expect(csv).not.toContain('private-id');
});

it('shows unresolved usage and exports blank unknowns separately from zero costs and counts', async () => {
  vi.mocked(getAiUsageSummary).mockResolvedValue({ ...summary, accounting: {
    attempts: 2, calculated: 1, calculatedUsd: 0, heldReservationUsd: 0.02,
    pending: 1, unresolved: 1, missingUsage: 0, unpriced: 0, legacy: 0
  } });
  const unknown = { id: 'pending', startedAt: '2026-09-11T12:00:00Z', operation: 'Embedding', model: 'example',
    status: 'Dispatched', inputTokens: null, outputTokens: null, totalTokens: null, durationMilliseconds: 0,
    estimatedCostUsd: null, reservedUsd: 0.02, costStatus: 'Pending', unresolved: true } as const;
  const zero = { ...unknown, id: 'zero', status: 'Succeeded', estimatedCostUsd: 0, inputTokens: 0,
    outputTokens: 0, totalTokens: 0, costStatus: 'Calculated', unresolved: false } as const;
  vi.mocked(getAiUsageHistory).mockResolvedValue({ ...history, items: [unknown, zero], totalCount: 2 });
  renderPage();
  expect(await screen.findByText(/Утриманий резерв/)).toBeInTheDocument();
  expect(await screen.findByText('Невизначений результат')).toBeInTheDocument();
  expect(usageCsv([unknown, zero])).toContain('"","","","0","","0.02","Очікується","Так"');
  expect(usageCsv([unknown, zero])).toContain('"0","0","0","0","0","0.02","Розраховано",""');
});

it('shows the recorded tariff and cache savings and exports the observed dimensions', async () => {
  const row = {
    id: 'priced', startedAt: '2026-09-11T12:00:00Z', operation: 'TutorAgent', model: 'gpt-4o-mini',
    returnedModel: 'gpt-4o-mini-2024-07-18', status: 'Succeeded' as const, inputTokens: 2000,
    outputTokens: 500, totalTokens: 2500, durationMilliseconds: 120, estimatedCostUsd: 0.00048750,
    pricingResultJson: JSON.stringify({
      observed: { input: 2000, output: 500, details: { cachedInput: 1500, reasoning: 200 } },
      result: {
        status: 'Calculated', tariff: { model: 'gpt-4o-mini', version: 'published-v1', effectiveFrom: '2026-01-01' },
        lines: [{ dimension: 'Input', tokens: 500, rate: 0.15, unroundedUsd: 0.000075 }],
        costUsd: 0.0004875, cacheSavingsUsd: 0.0001125, exceededReservation: true,
      },
    }),
  };
  vi.mocked(getAiUsageHistory).mockResolvedValue({ ...history, items: [row], totalCount: 1 });
  renderPage();
  expect(await screen.findByText(/Застосований тариф:.*published-v1/)).toBeInTheDocument();
  expect(screen.getByText(/Розрахована економія від кешу/)).toBeInTheDocument();
  expect(screen.getByText(/частина вихідних.*200/)).toBeInTheDocument();
  expect(screen.getByText('Розрахована сума перевищила резерв.')).toBeInTheDocument();
  expect(usageCsv([row])).toContain('"gpt-4o-mini-2024-07-18","published-v1","1500","200"');
  expect(usageCsv([row])).toContain('"0.0001125","Так"');
});
