import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../api/aiReconciliationApi';
import type { ImportPreview, ReconciliationDetail, ReconciliationRun } from '../../types/aiReconciliation';
import { AiReconciliationPage } from './AiReconciliationPage';

vi.mock('../../api/aiReconciliationApi', () => ({
  confirmBillingImport: vi.fn(), createReconciliationRun: vi.fn(), downloadReconciliation: vi.fn(),
  getBillingEvidence: vi.fn(), getBillingImports: vi.fn(), getReconciliationDetail: vi.fn(),
  getReconciliationRuns: vi.fn(), getReconciliationScope: vi.fn(), previewBillingImport: vi.fn(), reviewReconciliation: vi.fn(),
}));

const preview: ImportPreview = {
  state: 'Ready', validRows: 2, invalidRows: 0, duplicateRows: 0, issues: [],
  checksum: 'logical', sourceChecksum: 'source', currentRevisionId: null, reportId: null,
  report: { provider: 'OpenAI', organization: 'org-synthetic', project: 'proj-synthetic', from: '2026-07-01',
    toExclusive: '2026-07-03', currency: 'USD', sourceReference: 'synthetic-export', complete: true,
    amount: .25, models: ['model-a'], operations: ['TutorAgent'] },
};
const sample: ReconciliationRun = {
  id: 'run', actor: 'teacher', createdAt: '2026-07-05T12:00:00Z',
  query: { organization: 'org-synthetic', project: 'proj-synthetic', provider: 'OpenAI',
    from: '2026-07-01', toExclusive: '2026-07-03', model: 'model-a', operation: 'TutorAgent' },
  reviewState: 'Unreviewed',
  result: {
    status: 'DiscrepancyDetected', external: [{ currency: 'USD', amount: .25 }],
    local: { knownUsd: .20, operations: 2, unknown: 0, missingUsage: 0, unresolved: 0, legacy: 0,
      activeReservationUsd: 0, unresolvedReservationUsd: 0, administrativeDeltaUsd: 0, missingTariff: 0, unpricedWithUsage: 0 },
    signedDifferenceUsd: .05, absoluteDifferenceUsd: .05, relativeDifferencePercent: 25, coveragePercent: 100,
    coveredDays: 2, requestedDays: 2, absoluteToleranceUsd: .01, relativeTolerancePercent: 2, signals: [], reportIds: ['evidence'],
  },
};

function renderPage() {
  render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AiReconciliationPage />
  </QueryClientProvider></MemoryRouter>);
}

async function selectJson(user: ReturnType<typeof userEvent.setup>) {
  const file = new File(['{}'], 'report.json', { type: 'application/json' });
  await user.upload(screen.getByLabelText('Файл звіту JSON'), file);
  await user.click(screen.getByRole('button', { name: 'Переглянути імпорт' }));
  return file;
}

describe('AI reconciliation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.getBillingImports).mockResolvedValue([]);
    vi.mocked(api.getReconciliationRuns).mockResolvedValue([]);
    vi.mocked(api.getReconciliationScope).mockResolvedValue({
      organization: 'org-synthetic', project: 'proj-synthetic', from: '2026-07-01', toExclusive: '2026-08-01',
      absoluteToleranceUsd: .01, relativeTolerancePercent: 2,
    });
  });

  it('previews the provider report and requires explicit confirmation before committing', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewBillingImport).mockResolvedValue(preview);
    vi.mocked(api.confirmBillingImport).mockResolvedValue({ ...preview, reportId: 'import' });
    renderPage();
    const file = await selectJson(user);
    expect(await screen.findByText(/Коректні рядки: 2/)).toBeInTheDocument();
    expect(screen.getByText(/model-a.*TutorAgent/)).toBeInTheDocument();
    expect(api.confirmBillingImport).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Підтвердити імпорт' }));
    expect(api.confirmBillingImport).toHaveBeenCalledWith(file, preview);
    expect(await screen.findByText('Звіт імпортовано.')).toBeInTheDocument();
  });

  it('presents invalid rows and duplicate reports without allowing an import', async () => {
    const user = userEvent.setup();
    vi.mocked(api.previewBillingImport)
      .mockResolvedValueOnce({ ...preview, state: 'Invalid', validRows: 1, invalidRows: 1,
        issues: [{ row: 2, code: 'RowFields' }], report: null })
      .mockResolvedValueOnce({ ...preview, state: 'Duplicate', reportId: 'already-imported' });
    renderPage();
    await selectJson(user);
    expect(await screen.findByText(/Рядок 2/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Підтвердити імпорт' })).not.toBeInTheDocument();
    await selectJson(user);
    expect(await screen.findByText('Ці дані вже імпортовано.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Підтвердити імпорт' })).not.toBeInTheDocument();
  });

  it('uses inclusive UTC dates in the UI and presents missing external data and coverage independently', async () => {
    const user = userEvent.setup();
    const missing: ReconciliationRun = { ...sample, result: {
      ...sample.result, status: 'AwaitingProviderData', external: [], signedDifferenceUsd: null, relativeDifferencePercent: null,
      absoluteDifferenceUsd: null, coveredDays: 0, coveragePercent: 50, signals: ['MissingProviderData'],
    } };
    vi.mocked(api.createReconciliationRun).mockResolvedValueOnce(missing).mockResolvedValueOnce({
      ...sample, result: { ...missing.result, status: 'IncompleteCoverage', external: sample.result.external,
        coveredDays: 1, signals: ['PartialPeriod'] },
    });
    renderPage();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Організація' })).toHaveValue('org-synthetic'));
    fireEvent.change(screen.getByLabelText('Від'), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByLabelText('До'), { target: { value: '2026-07-02' } });
    await user.click(screen.getByRole('button', { name: 'Фільтрувати історію' }));
    expect(api.getReconciliationRuns).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-07-01', toExclusive: '2026-07-03', project: 'proj-synthetic',
    }), expect.any(AbortSignal));
    await user.click(screen.getByRole('button', { name: 'Виконати звірку' }));
    expect(await screen.findByText('Очікуємо дані постачальника')).toBeInTheDocument();
    expect(screen.getByText('50 %')).toBeInTheDocument();
    expect(screen.getByText('Немає даних')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Виконати звірку' }));
    expect(await screen.findByText('Неповне покриття')).toBeInTheDocument();
    expect(screen.getByText('Частина днів не має повного звіту.')).toBeInTheDocument();
  });

  it('shows a discrepancy and records review and resolution separately', async () => {
    const user = userEvent.setup();
    let current: ReconciliationDetail = { run: sample, reviews: [] };
    vi.mocked(api.getReconciliationDetail).mockImplementation(async () => current);
    vi.mocked(api.getReconciliationRuns).mockResolvedValue([sample]);
    vi.mocked(api.reviewReconciliation).mockImplementation(async (_, command) => {
      current = {
        run: { ...current.run, reviewState: command.state },
        reviews: [{ ...command, id: command.state, createdAt: sample.createdAt, actor: 'teacher',
          previous: current.run.reviewState }, ...current.reviews],
      };
      return current.reviews[0];
    });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Виявлено розбіжність' }));
    const dialog = await screen.findByRole('dialog', { name: 'Деталі звірки' });
    expect(await within(dialog).findByText('Постачальник мінус MathArchive')).toBeInTheDocument();
    expect(within(dialog).getByText(/Абсолютна різниця.*25 %/)).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Пояснення' }), 'Перевірено джерело');
    await user.click(within(dialog).getByRole('button', { name: 'Позначити розглянутою' }));
    expect(api.reviewReconciliation).toHaveBeenCalledWith('run', expect.objectContaining({ previousReviewId: null, state: 'Reviewed' }));
    expect(await within(dialog).findByText('Розгляд · Розглянуто')).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Пояснення' }), 'Пояснення збережено');
    await user.click(within(dialog).getByRole('button', { name: 'Закрити розгляд' }));
    expect(api.reviewReconciliation).toHaveBeenLastCalledWith('run', expect.objectContaining({ previousReviewId: 'Reviewed', state: 'Resolved' }));
    expect(await within(dialog).findByText('Розгляд · Закрито')).toBeInTheDocument();
    expect(within(dialog).getByText('Виявлено розбіжність')).toBeInTheDocument();
  });
});

