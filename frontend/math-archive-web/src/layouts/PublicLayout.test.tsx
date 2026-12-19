import { useEffect } from 'react';
import { useNoraOutlet } from '../components/nora/useNoraSearch';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askAssistant, getAssistantStatus } from '../api/aiApi';
import { PublicLayout } from './PublicLayout';
import { httpClient } from '../api/httpClient';
import { defaultNoraSettings, noraSettingsQuery } from '../api/noraApi';

vi.mock('../api/studentApi', () => ({ studentApi: { me: vi.fn().mockResolvedValue(null) } }));
vi.mock('../api/aiApi', () => ({ askAssistant: vi.fn(), getAssistantStatus: vi.fn() }));
vi.mock('../api/analyticsApi', () => ({ trackSiteVisit: vi.fn() }));
beforeEach(() => {
  vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: false, maxPromptLength: 2000 });
  vi.spyOn(httpClient, 'get').mockResolvedValue({ data: { ...defaultNoraSettings, updatedAt: null } });
});
afterEach(() => vi.restoreAllMocks());
function renderLayout(initialEntry = '/materials') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[initialEntry]}><Routes>
    <Route element={<PublicLayout />}><Route path="/materials" element={<main data-testid="normal-page">Навчальні матеріали <Link to="/about">Читати про сайт</Link></main>} />
      <Route path="/" element={<div>Головна сторінка</div>} /><Route path="/materials/context-id" element={<ContextMaterial />} /><Route path="/about" element={<div>Про вчителя</div>} /><Route path="/materials/real-id" element={<div>Сторінка матеріалу</div>} /></Route>
  </Routes></MemoryRouter></QueryClientProvider>);
  return client;
}

function ContextMaterial() {
  const report = useNoraOutlet()?.reportMaterial;
  useEffect(() => {
    report?.({ action: 'view', material: { documentId: '12345678-1234-1234-1234-123456789abc', title: 'Дроби', grade: 6, topic: 'Дроби', documentType: 'Theory' } });
  }, [report]);
  return <div>Контекст матеріалу</div>;
}

describe('educational mascot launches', () => {
  beforeEach(() => {
    vi.mocked(askAssistant).mockReset();
    vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: true, maxPromptLength: 2000 });
  });

  async function choose(name: string) {
    fireEvent.click(await screen.findByRole('button', { name: 'Відкрити меню маскота' }));
    fireEvent.click(await screen.findByRole('menuitem', { name }));
  }

  it('keeps a custom draft until the student accepts a catalog replacement', async () => {
    renderLayout('/materials?class=7&topic=Рівняння');
    await choose('Допоможи знайти матеріали');
    const first = await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 });
    expect(first).toHaveValue('Знайди навчальні матеріали з теми «Рівняння».');
    expect(screen.getByRole('button', { name: 'Клас і тема · 7 клас · Рівняння' })).toBeInTheDocument();
    fireEvent.change(first, { target: { value: 'Моя власна чернетка' } });
    fireEvent.click(screen.getByRole('button', { name: 'Згорнути AI-помічника' }));
    await choose('Допоможи знайти матеріали');
    fireEvent.click(screen.getByRole('button', { name: 'Зберегти мою чернетку' }));
    expect(first).toHaveValue('Моя власна чернетка');
    await choose('Допоможи знайти матеріали');
    fireEvent.click(screen.getByRole('button', { name: 'Замінити чернетку' }));
    expect(first).toHaveValue('Знайди навчальні матеріали з теми «Рівняння».');
    expect(askAssistant).not.toHaveBeenCalled();
  });

  it('passes the verified material filter only on explicit submission', async () => {
    vi.mocked(askAssistant).mockResolvedValue({ requestId: 'id', answer: 'Пояснення дробів', generalKnowledge: false, sources: [] });
    renderLayout('/materials/context-id');
    await choose('Пояснити цей матеріал');
    expect((await screen.findByLabelText('Твоє запитання') as HTMLTextAreaElement).value).toContain('«Дроби»');
    expect(askAssistant).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Запитати' }));
    await waitFor(() => expect(askAssistant).toHaveBeenCalledWith(expect.stringContaining('«Дроби»'), 6, 'Дроби', expect.any(AbortSignal),
      '12345678-1234-1234-1234-123456789abc'));
  });

  it('opens the current daily fact as a draft without sending it', async () => {
    renderLayout('/');
    await choose('Наші пригоди');
    expect(screen.getByRole('heading', { name: 'Математичний факт дня' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Дізнатися більше з AI-помічником' }));
    const question = await screen.findByLabelText('Твоє запитання');
    expect((question as HTMLTextAreaElement).value).toMatch(/^Поясни/);
    expect(askAssistant).not.toHaveBeenCalled();
  });

  it('keeps home navigation usable with the assistant disabled', async () => {
    vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: false, maxPromptLength: 2000 });
    renderLayout('/');
    await choose('Знайти матеріали');
    expect(screen.getByTestId('normal-page')).toBeInTheDocument();
    expect(askAssistant).not.toHaveBeenCalled();
  });
});

describe('public Nora settings', () => {
  it('loads the global costume and leaves the history privacy controls available when disabled', async () => {
    const settings = { ...defaultNoraSettings, appearanceMode: 'manual', selectedAppearance: 'winter', updatedAt: null } as const;
    const request = vi.spyOn(httpClient, 'get').mockResolvedValue({ data: settings });
    try {
      const client = renderLayout();
      await screen.findByRole('button', { name: 'Відкрити меню маскота' });
      expect(document.querySelector('.nora')).toHaveAttribute('data-appearance', 'winter');
      expect(request).toHaveBeenCalledWith('/api/nora/settings', expect.objectContaining({ signal: expect.any(AbortSignal) }));
      act(() => { client.setQueryData(noraSettingsQuery.queryKey, { ...settings, isEnabled: false }); });
      await waitFor(() => expect(document.querySelector('.nora')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Історія переглядів' }));
      expect(screen.getByRole('switch', { name: 'Записувати історію переглядів' })).toBeEnabled();
    } finally { request.mockRestore(); }
  });

  it('removes legacy visibility and uses the calm fallback on a settings error', async () => {
    const request = vi.spyOn(httpClient, 'get').mockRejectedValue(new Error('offline'));
    localStorage.setItem('mathArchiveNoraMode', 'hidden');
    try {
      renderLayout();
      expect(await screen.findByRole('button', { name: 'Відкрити меню маскота' })).toBeVisible();
      expect(document.querySelector('.nora')).toHaveAttribute('data-mode', 'calm');
      expect(localStorage.getItem('mathArchiveNoraMode')).toBeNull();    } finally {
      request.mockRestore();
      localStorage.removeItem('mathArchiveNoraMode');
    }
  });
});
describe('public assistant chat', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: true, maxPromptLength: 2000 }); });
  it('takes keyboard users straight to content and offers the assistant in the menu', async () => {
    const user = userEvent.setup();
    renderLayout();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Перейти до вмісту' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(document.getElementById('public-main')).toHaveFocus();
    await screen.findByRole('button', { name: 'AI-помічник' });
    await user.click(screen.getByRole('button', { name: 'Відкрити меню' }));
    expect(await screen.findByRole('link', { name: 'AI-помічник' })).toHaveAttribute('href', '/assistant');
  });
  it('removes Assistant from navigation and shows an enabled, labelled floating launcher', async () => {
    renderLayout();
    const nav = screen.getByRole('navigation', { name: 'Основна навігація' });
    expect(within(nav).queryByRole('link', { name: 'AI-помічник' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'AI-помічник' })).toHaveAttribute('aria-haspopup', 'dialog');
  });
  it('does not show a button or placeholder for disabled assistant', async () => {
    vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: false, maxPromptLength: 2000 });
    renderLayout(); await waitFor(() => expect(getAssistantStatus).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'AI-помічник' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('normal-page')).toBeInTheDocument();
  });
  it('does not advertise availability before status resolves', async () => {
    let complete!: (value: { enabled: boolean; maxPromptLength: number }) => void;
    vi.mocked(getAssistantStatus).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    renderLayout();
    expect(screen.queryByRole('button', { name: 'AI-помічник' })).not.toBeInTheDocument();
    complete({ enabled: false, maxPromptLength: 2000 });
    await waitFor(() => expect(getAssistantStatus).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'AI-помічник' })).not.toBeInTheDocument();
  });
  it('hides launcher on status error and on a later disabled status', async () => {
    const client = renderLayout();
    await screen.findByRole('button', { name: 'AI-помічник' });
    vi.mocked(getAssistantStatus).mockRejectedValue(new Error('private provider error'));
    await client.invalidateQueries({ queryKey: ['assistant', 'status'] });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'AI-помічник' })).not.toBeInTheDocument());
    expect(screen.queryByText('private provider error')).not.toBeInTheDocument();
    vi.mocked(getAssistantStatus).mockResolvedValue({ enabled: false, maxPromptLength: 2000 });
    await client.invalidateQueries({ queryKey: ['assistant', 'status'] });
    expect(screen.queryByRole('button', { name: 'AI-помічник' })).not.toBeInTheDocument();
  });
  it('opens by keyboard, closes with Escape and restores launcher focus without navigating', async () => {
    renderLayout(); const user = userEvent.setup();
    const launcher = await screen.findByRole('button', { name: 'AI-помічник' });
    act(() => launcher.focus()); await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'AI-помічник' })).toBeInTheDocument();
    const close = await screen.findByRole('button', { name: 'Закрити AI-помічника' });
    await waitFor(() => expect(close).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('normal-page')).toBeInTheDocument();
    expect(launcher).toHaveFocus();
  });
  it('preserves drafts and responses when closed, reopened and browsing another public page', async () => {
    vi.mocked(askAssistant).mockResolvedValue({ requestId: 'id', answer: '**Натуральні числа** — для лічби.', generalKnowledge: false, sources: [] });
    renderLayout();
    fireEvent.click(await screen.findByRole('button', { name: 'AI-помічник' }));
    const input = await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 });
    fireEvent.change(input, { target: { value: 'Поясни натуральні числа' } });
    fireEvent.click(screen.getByRole('button', { name: 'Закрити AI-помічника' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('link', { name: 'Читати про сайт' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI-помічник' }));
    expect(await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 })).toHaveValue('Поясни натуральні числа');
    fireEvent.click(screen.getByRole('button', { name: 'Запитати' }));
    expect(await screen.findByText('Натуральні числа')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Закрити AI-помічника' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Про вчителя')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI-помічник' }));
    expect(await screen.findByText('Натуральні числа')).toBeInTheDocument();
    expect(askAssistant).toHaveBeenCalledTimes(1);
  });
  it('opens real sources in the current page and minimizes chat while preserving its answer', async () => {
    vi.mocked(askAssistant).mockResolvedValue({ requestId: 'id', answer: 'Знайдено матеріал.', generalKnowledge: false,
      sources: [{ materialId: 'real-id', title: 'Натуральні числа', grade: 5, topic: 'Числа', url: '/materials/real-id' }] });
    renderLayout(); fireEvent.click(await screen.findByRole('button', { name: 'AI-помічник' }));
    fireEvent.change(await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 }), { target: { value: 'Знайди матеріал' } });
    fireEvent.click(screen.getByRole('button', { name: 'Запитати' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Натуральні числа · 5 клас' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Сторінка матеріалу')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI-помічник' }));
    expect(await screen.findByText('Знайдено матеріал.')).toBeInTheDocument();
  });
  it('preserves one active request through expanded and full-screen modes', async () => {
    let resolve!: (answer: Awaited<ReturnType<typeof askAssistant>>) => void;
    vi.mocked(askAssistant).mockImplementation(() => new Promise(done => { resolve = done; }));
    renderLayout();
    fireEvent.click(await screen.findByRole('button', { name: 'AI-помічник' }));
    const mascot = await screen.findByRole('button', { name: 'Відкрити меню маскота' });
    const dialog = screen.getByRole('dialog', { name: 'AI-помічник' });
    expect(dialog).not.toHaveAttribute('aria-modal');
    fireEvent.click(screen.getByRole('button', { name: 'Розширити вікно' }));
    const handle = screen.getByRole('button', { name: 'Змінити розмір вікна стрілками' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    const input = await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 });
    fireEvent.change(input, { target: { value: 'Поясни дроби' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(askAssistant).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'На весь екран' }));
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(await screen.findByLabelText('Твоє запитання')).toBe(input);
    expect(dialog).not.toHaveTextContent(/\bNora\b|Нора/);
    await act(async () => resolve({ requestId: 'test', answer: 'Дріб має чисельник і знаменник.', sources: [], generalKnowledge: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Відновити вікно' }));
    expect(screen.getByRole('button', { name: 'Змінити розмір вікна стрілками' })).toBeInTheDocument();
    expect(await screen.findByText('Дріб має чисельник і знаменник.')).toBeInTheDocument();
    expect(askAssistant).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Відкрити меню маскота' })).toBe(mascot);
  });
  it('uses a full-screen closeable dialog on a mobile viewport', async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('max-width'), media: query,
      onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() }));
    try {
      renderLayout(); fireEvent.click(await screen.findByRole('button', { name: 'AI-помічник' }));
      const dialog = await screen.findByRole('dialog', { name: 'AI-помічник' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(await screen.findByLabelText('Твоє запитання', {}, { timeout: 10000 })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Закрити AI-помічника' })).toBeInTheDocument();
    } finally { window.matchMedia = original; }
  });
});

