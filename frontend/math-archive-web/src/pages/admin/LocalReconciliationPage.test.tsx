import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, getTrainerLimits } from '../../api/documentsApi';
import { compareLocalFiles, getReconciliationScope } from '../../api/reconciliationApi';
import { LocalReconciliationPage } from './LocalReconciliationPage';
import { createHasher, type FileReference } from './localReconciliation';
import type { DocumentDto } from '../../types/documents';

vi.mock('../../api/documentsApi', () => ({
  createDocument: vi.fn(), getTrainerLimits: vi.fn()
}));
vi.mock('../../api/reconciliationApi', () => ({
  compareLocalFiles: vi.fn(), getReconciliationScope: vi.fn(), indexStoredFiles: vi.fn()
}));
vi.mock('./localReconciliation', async importOriginal => ({
  ...await importOriginal<typeof import('./localReconciliation')>(), createHasher: vi.fn()
}));

const matching = (items: FileReference[]) => items.map(item => ({
  id: item.id, status: 'missing' as const, identical: [], sameName: [], incomplete: false
}));
const fileAt = (name: string, folder: string) => Object.defineProperty(new File([name], name, { type: 'application/pdf' }),
  'webkitRelativePath', { value: folder + '/' + name });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><LocalReconciliationPage /></MemoryRouter></QueryClientProvider>);
}

async function selectFolder(files: File[]) {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Вибрати папку' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Локальна папка'), { target: { files } });
  return screen.findByRole('button', { name: 'Почати звірку' });
}

describe('local reconciliation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getTrainerLimits).mockResolvedValue({ maximumFileSize: 1024 * 1024 });
    vi.mocked(compareLocalFiles).mockImplementation(async items => matching(items));
    vi.mocked(getReconciliationScope).mockResolvedValue([]);
    vi.mocked(createHasher).mockImplementation(() => ({
      hash: async file => file.name.padEnd(64, '0'), dispose: vi.fn()
    }));
  });

  it('sends only file metadata and reviews a mixed-grade bulk upload before submitting', async () => {
    const user = userEvent.setup();
    vi.mocked(createDocument).mockResolvedValue({ id: 'new' } as DocumentDto);
    renderPage();
    const start = await selectFolder([fileAt('a.pdf', 'Архів/5 клас'), fileAt('b.pdf', 'Архів/8 клас/Геометрія')]);
    await user.click(start);
    await screen.findByRole('heading', { name: 'Результати звірки' });
    const payload = vi.mocked(compareLocalFiles).mock.calls[0][0];
    expect(payload.map(({ grade, fileName }) => [grade, fileName])).toEqual([[5, 'a.pdf'], [8, 'b.pdf']]);
    expect(Object.keys(payload[0]).sort()).toEqual(['fileName', 'grade', 'hash', 'id', 'size']);
    expect(getReconciliationScope).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: 'Вибрати незавантажені файли на цій сторінці' }));
    await user.click(screen.getByRole('button', { name: 'Переглянути вибрані файли (2)' }));
    const dialog = screen.getByRole('dialog');
    const draft = within(dialog);
    expect(createDocument).not.toHaveBeenCalled();
    expect(draft.getByRole('textbox', { name: 'Назва' })).toHaveValue('a');
    await user.type(draft.getByRole('textbox', { name: 'Тема' }), 'Дроби');
    await user.click(draft.getByRole('combobox', { name: 'Тип матеріалу' }));
    await user.click(screen.getByRole('option', { name: 'Формули' }));
    await user.click(draft.getByRole('combobox', { name: 'Файл для перегляду' }));
    await user.click(screen.getByRole('option', { name: 'b.pdf · 8 клас' }));
    await user.type(draft.getByRole('textbox', { name: 'Тема' }), 'Трикутники');
    await user.click(draft.getByRole('combobox', { name: 'Тип матеріалу' }));
    await user.click(screen.getByRole('option', { name: 'Формули' }));
    await user.click(draft.getByRole('button', { name: 'Підтвердити завантаження (2)' }));
    await waitFor(() => expect(createDocument).toHaveBeenCalledTimes(2));
    expect(vi.mocked(createDocument).mock.calls.map(([form]) => [form.get('grade'), form.get('topic')]))
      .toEqual([['5', 'Дроби'], ['8', 'Трикутники']]);
    await waitFor(() => expect(compareLocalFiles).toHaveBeenCalledTimes(2));
  });

  it('requests website-only rows only after confirming complete coverage for the detected class', async () => {
    const user = userEvent.setup();
    renderPage();
    const start = await selectFolder([fileAt('a.pdf', '7 клас/Алгебра')]);
    expect(screen.getByRole('combobox', { name: 'Обсяг звірки' })).toHaveTextContent('Один клас');
    await user.click(screen.getByRole('checkbox', { name: '7 клас — вибрано повну добірку' }));
    await user.click(start);
    await screen.findByRole('heading', { name: 'Результати звірки' });
    expect(getReconciliationScope).toHaveBeenCalledWith([7], expect.any(AbortSignal));
    await user.click(screen.getByRole('combobox', { name: 'Обсяг звірки' }));
    await user.click(screen.getByRole('option', { name: 'Частина добірки' }));
    await user.click(screen.getByRole('button', { name: 'Почати звірку' }));
    await screen.findByRole('heading', { name: 'Результати звірки' });
    expect(getReconciliationScope).toHaveBeenCalledTimes(1);
  });

  it('assigns nested unknown folders, excludes irrelevant folders, and reports unsupported files', async () => {
    const user = userEvent.setup();
    renderPage();
    const start = await selectFolder([
      fileAt('mapped.pdf', 'Архів/Невідоме/Геометрія'),
      fileAt('skip.pdf', 'Архів/Особисте'),
      fileAt('notes.zip', 'Архів/Невідоме')
    ]);
    expect(screen.getByText(/Без класу: 2/)).toBeInTheDocument();
    expect(screen.getByText(/Непідтримувані файли \(1\)/)).toBeInTheDocument();
    const chooseMapping = async (folder: string, mapping: string) => {
      const row = screen.getByText(folder).closest('tr')!;
      await user.click(within(row).getByRole('combobox', { name: 'Призначення папки' }));
      await user.click(screen.getByRole('option', { name: mapping }));
    };
    await chooseMapping('Архів/Невідоме', 'Загальні матеріали');
    await chooseMapping('Архів/Особисте', 'Виключити папку');
    expect(screen.getByText(/Без класу: 0 · Виключено: 1/)).toBeInTheDocument();
    await user.click(start);
    await screen.findByRole('heading', { name: 'Результати звірки' });
    expect(vi.mocked(compareLocalFiles).mock.calls[0][0]).toEqual([expect.objectContaining({ grade: null, fileName: 'mapped.pdf' })]);
  });

  it('leaves an empty selection without results', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Вибрати папку' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Локальна папка'), { target: { files: [] } });
    expect(await screen.findByText(/У вибраній папці немає файлів/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Почати звірку' })).not.toBeInTheDocument();
    expect(compareLocalFiles).not.toHaveBeenCalled();
  });

  it('batches large collections, reports duplicate content and keeps results after a partial failure', async () => {
    const user = userEvent.setup();
    vi.mocked(createHasher).mockReturnValue({ hash: async () => 'A'.repeat(64), dispose: vi.fn() });
    vi.mocked(compareLocalFiles).mockRejectedValueOnce(new Error('offline'));
    renderPage();
    const files = Array.from({ length: 205 }, (_, index) => fileAt('file-' + index + '.pdf', '11 клас'));
    await user.click(await selectFolder(files));
    expect(await screen.findByRole('button', { name: 'Дублікати · 105' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Потребують перевірки · 100' })).toBeInTheDocument();
    expect(vi.mocked(compareLocalFiles).mock.calls.map(([batch]) => batch.length)).toEqual([100, 100, 5]);
  });

  it('cancels a pending comparison and allows retrying the same selection', async () => {
    const user = userEvent.setup();
    vi.mocked(compareLocalFiles).mockImplementationOnce((_, signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    }));
    renderPage();
    await user.click(await selectFolder([fileAt('a.pdf', '8 клас')]));
    await waitFor(() => expect(compareLocalFiles).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(await screen.findByText(/Звірку скасовано/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Почати звірку' }));
    expect(await screen.findByRole('button', { name: 'Не завантажені · 1' })).toBeInTheDocument();
  });
});
