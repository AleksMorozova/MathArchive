import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../api/aiApi';
import { AssistantAdminPage } from './AssistantAdminPage';
import type { AssistantSettings } from '../../types/assistant';
vi.mock('../../api/aiApi', () => ({ getAssistantSettings: vi.fn(), getAssistantDailyBudget: vi.fn(), getAssistantStatistics: vi.fn(), getAssistantRequests: vi.fn(), getRagStatus: vi.fn(), getAssistantRequest: vi.fn(), saveAssistantSettings: vi.fn(), reindexRag: vi.fn(), saveRagText: vi.fn(), getRagText: vi.fn(), extractRagVision: vi.fn(), scheduleRagIndexing: vi.fn() }));
const settings: AssistantSettings = { enabled: true, ragEnabled: true, tutorEnabled: true, exerciseEnabled: true, verifierEnabled: true, generalKnowledgeFallback: false, llmRouterEnabled: false, tutorModel: '', exerciseModel: '', verifierModel: '', routerModel: '', embeddingModel: 'embed', visionModel: '', topK: 4, minimumRelevance: 0.35, chunkCharacters: 2800, chunkOverlapCharacters: 300, maxDocumentCharacters: 150000, maxPromptLength: 2000, maxInputTokens: 100000, maxOutputTokens: 1200, maxAgentCalls: 8, maxLlmCalls: 6, maxRetries: 1, timeoutSeconds: 60, maxRequestCostUsd: 0.05, dailyBudgetUsd: 1, requestsPerIdentityPerMinute: 40, globalRequestsPerMinute: 120, maxConcurrentRequests: 30, retentionDays: 30 };
const renderPage = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AssistantAdminPage /></QueryClientProvider>);
describe('AssistantAdminPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getAssistantSettings).mockResolvedValue(settings);
    vi.mocked(api.getAssistantDailyBudget).mockResolvedValue({ budgetUsd: 1, estimatedCommittedUsd: 0.2, remainingUsd: 0.8, exhausted: false, percentConsumed: 20, dayBoundary: 'UTC' });
    vi.mocked(api.getAssistantStatistics).mockResolvedValue({ requests: 0, succeeded: 0, failed: 0, rateLimited: 0, budgetRejected: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, averageDurationMs: 0, llmCalls: 0, ragSearches: 0, activeUsers: 0, retries: 0, retrievedChunks: 0, agents: [] });
    vi.mocked(api.getAssistantRequests).mockResolvedValue([]);
    vi.mocked(api.getRagStatus).mockResolvedValue({ indexedMaterials: 0, totalChunks: 0, failedMaterials: 0, lastIndexingTime: null, lastFullReindex: null, embedding: null, pending: [], materials: [], distribution: [], totalMaterials: 0, needsTextMaterials: 0, needsReviewMaterials: 0, pendingMaterials: 0, visionCandidates: 0 });
    vi.mocked(api.reindexRag).mockResolvedValue();
    vi.mocked(api.scheduleRagIndexing).mockResolvedValue();
  });
  it('requires confirmation before reindexing', async () => {
    renderPage();
    expect(screen.queryByText('Статистика за період')).not.toBeInTheDocument();
    expect(api.getAssistantStatistics).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Переіндексувати RAG без OCR' }));
    expect(api.reindexRag).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Підтвердити' }));
    await waitFor(() => expect(api.reindexRag).toHaveBeenCalledTimes(1));
  });
  it('saves public-off preparation settings independently and explains the stop controls', async () => {
    vi.mocked(api.saveAssistantSettings).mockResolvedValue();
    renderPage();
    const publicSwitch = await screen.findByRole('switch', { name: 'Публічний AI-помічник увімкнений' });
    const ragSwitch = screen.getByRole('switch', { name: 'RAG / автоматична індексація' });
    expect(publicSwitch).toHaveAccessibleDescription(/Дозволяє учням/);
    expect(ragSwitch).toHaveAccessibleDescription(/Працює без публічного помічника/);
    fireEvent.click(publicSwitch);
    expect(publicSwitch).not.toBeChecked(); expect(ragSwitch).toBeChecked();
    expect(screen.getByText(/вимкни обидва перемикачі й збережи/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Зберегти налаштування' }));
    await waitFor(() => expect(api.saveAssistantSettings).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, ragEnabled: true }), expect.anything()));
    expect(screen.getByRole('button', { name: 'Переіндексувати RAG без OCR' })).toBeEnabled();
  });
  it('allows preparing the archive when public chat is disabled and prevents repeated scheduling', async () => {
    vi.mocked(api.getAssistantSettings).mockResolvedValue({ ...settings, enabled: false });
    let finish!: () => void;
    vi.mocked(api.scheduleRagIndexing).mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    renderPage();
    const button = await screen.findByRole('button', { name: 'Індексувати відсутні / повторити невдалі' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(api.scheduleRagIndexing).toHaveBeenCalledWith(undefined));
    expect(button).toBeDisabled();
    finish();
    expect(await screen.findByText(/Матеріали очікують індексації/)).toBeInTheDocument();
  });
  it('shows NeedsText counts and requires explicit confirmation before paid bulk OCR', async () => {
    const status = await api.getRagStatus();
    vi.mocked(api.getRagStatus).mockResolvedValue({ ...status, totalMaterials: 2, needsTextMaterials: 2, visionCandidates: 2 });
    let complete!: () => void;
    vi.mocked(api.extractRagVision).mockImplementation(() => new Promise<void>(resolve => { complete = resolve; }));
    renderPage();
    expect(await screen.findByText(/Потребують тексту: 2/)).toBeInTheDocument();
    expect(api.extractRagVision).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Розпізнати матеріали, що потребують тексту' }));
    expect(api.extractRagVision).not.toHaveBeenCalled();
    expect(await screen.findByText(/Матеріалів-кандидатів: 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Підтвердити платне OCR' }));
    await waitFor(() => expect(api.extractRagVision).toHaveBeenCalledWith(undefined));
    expect(await screen.findByRole('button', { name: 'Розпізнаємо…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Переіндексувати RAG без OCR' })).toBeDisabled();
    complete();
  });
  it('loads extracted text for review and preserves dirty edits through background refresh', async () => {
    const status = await api.getRagStatus();
    const material = { materialId: 'real-id', title: 'Лінійні рівняння', status: 'NeedsReview', fileType: '.png', extractionMethod: 'Vision/OCR', extractionStatus: 'NeedsReview', extractedAt: '2026-10-03T19:00:00Z', extractionError: null, visionEligible: false };
    vi.mocked(api.getRagStatus).mockResolvedValue({ ...status, totalMaterials: 1, needsReviewMaterials: 1, materials: [material], pending: [material] });
    vi.mocked(api.getRagText).mockResolvedValue({ text: 'ax + b = 0 [Нерозбірливо]', extractedText: 'ax + b = 0 [Нерозбірливо]', approvedText: null, originalExtractionMethod: 'Vision/OCR', extractionMethod: 'Vision/OCR', extractionStatus: 'NeedsReview', extractedAt: null, extractionError: null });
    vi.mocked(api.saveRagText).mockResolvedValue();
    renderPage();
    fireEvent.mouseDown(await screen.findByLabelText('Матеріал для перевіреного тексту'));
    fireEvent.click(await screen.findByRole('option', { name: 'Лінійні рівняння · NeedsReview' }));
    await waitFor(() => expect(screen.getByLabelText('Перевірений текст')).toHaveValue('ax + b = 0 [Нерозбірливо]'), { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Перевірений текст'), { target: { value: 'Учитель перевірив: ax + b = 0.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await waitFor(() => expect(api.getRagText).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Перевірений текст')).toHaveValue('Учитель перевірив: ax + b = 0.');
    expect(screen.getByRole('link', { name: 'Переглянути матеріал' })).toHaveAttribute('href', '/admin/documents/real-id');
    fireEvent.click(screen.getByRole('button', { name: 'Зберегти текст та індексувати' }));
    await waitFor(() => expect(api.saveRagText).toHaveBeenCalledWith('real-id', 'Учитель перевірив: ax + b = 0.'));
  }, 10000);
});

it('keeps a draft across settings tabs and blocks invalid values', async () => {
  vi.mocked(api.saveAssistantSettings).mockResolvedValue();
  renderPage();
  fireEvent.click(await screen.findByRole('tab', { name: 'Моделі' }));
  const model = screen.getByLabelText('Модель embeddings');
  fireEvent.change(model, { target: { value: '' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Бюджет і токени' }));
  fireEvent.click(screen.getByRole('button', { name: 'Зберегти налаштування' }));
  expect(api.saveAssistantSettings).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Модель embeddings')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Модель embeddings'), { target: { value: 'new-embed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Зберегти налаштування' }));
  await waitFor(() => expect(api.saveAssistantSettings).toHaveBeenCalledWith(expect.objectContaining({ embeddingModel: 'new-embed' }), expect.anything()));
});

it('shows ready and unavailable tariffs alongside the daily budget', async () => {
  vi.mocked(api.getAssistantSettings).mockResolvedValue(settings);
  vi.mocked(api.getAssistantDailyBudget).mockResolvedValue({
    budgetUsd: 1, estimatedCommittedUsd: 0, remainingUsd: 1, exhausted: false, percentConsumed: 0, dayBoundary: 'UTC',
    pricing: [
      { stage: 'IndexEmbedding', model: 'text-embedding-3-small', status: 'Ready', version: 'embeddings-v1' },
      { stage: 'ImagePosterTransformation', model: 'gpt-image-2', status: 'MissingTariff', version: null }
    ]
  });
  renderPage();
  fireEvent.click(await screen.findByText('Готовність тарифів AI'));
  expect(screen.getByText(/Векторизація матеріалів.*embeddings-v1/)).toBeInTheDocument();
  expect(screen.getByText(/Генерація постерів.*Немає чинного тарифу/)).toBeInTheDocument();
});
