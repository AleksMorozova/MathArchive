import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteDocument, getDocuments, setDocumentActivation } from '../../api/documentsApi';
import { queryKeys } from '../../api/queryKeys';
import { AdminDocumentsPage } from './AdminDocumentsPage';
import { presetDates } from '../../utils/analyticsDates';

vi.mock('../../api/documentsApi', () => ({
  deleteDocument: vi.fn(async () => undefined),
  getDocuments: vi.fn(),
  getTopics: vi.fn(async () => []),
  getDocumentActivationCounts: vi.fn(async () => ({ total: 1, active: 1, hidden: 0 })),
  setDocumentActivation: vi.fn(async () => undefined)
}));

describe('AdminDocumentsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDocuments).mockResolvedValue({
      items: [createDocument()],
      page: 1,
      pageSize: 12,
      totalCount: 1,
      totalPages: 1
    });
  });

  it('keeps date presets available in the compact layout and indicates an active date filter', async () => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query === '(max-width:900px)', addEventListener: vi.fn(), removeEventListener: vi.fn()
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      const user = userEvent.setup();
      renderPage(createQueryClient());
      await screen.findByText('Пам’ятка з геометрії');
      expect(screen.getByLabelText('Пошук матеріалів')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Додати матеріал' })).toBeVisible();
      const dates = screen.getByText('Дата додавання', { exact: true });
      expect(dates.closest('details')).not.toHaveAttribute('open');
      await user.click(dates);
      await user.click(screen.getByRole('button', { name: 'Сьогодні' }));
      await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(expect.objectContaining({
        createdFrom: presetDates(1).from, createdTo: presetDates(1).to
      }), expect.any(AbortSignal)));
      expect(screen.getByText('Дата додавання · вибрано')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Очистити фільтри' }));
      await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(expect.objectContaining({ createdFrom: '', createdTo: '' }), expect.any(AbortSignal)));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('invalidates document lists and removes deleted document detail after successful delete', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const removeQueries = vi.spyOn(queryClient, 'removeQueries');

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AdminDocumentsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText('Пам’ятка з геометрії');
    await user.click(screen.getByRole('button', { name: 'Видалити назавжди' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Видалити назавжди' }));

    await waitFor(() => expect(deleteDocument).toHaveBeenCalled());
    expect(vi.mocked(deleteDocument).mock.calls[0][0]).toBe('document-id');
    expect(removeQueries).toHaveBeenCalledWith({ queryKey: queryKeys.document('document-id') });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['documents'] });
  });

  it('hides a material through confirmation and sends the status filter to the server', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderPage(queryClient);

    await screen.findByRole('button', { name: 'Приховати' });
    await user.click(screen.getByRole('button', { name: 'Приховати' }));
    expect(setDocumentActivation).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Приховати матеріал' }));
    expect(await screen.findByText('Матеріал приховано.')).toBeVisible();
    expect(setDocumentActivation).toHaveBeenCalledWith('document-id', false);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.document('document-id') });

    await user.click(await screen.findByRole('combobox', { name: /Статус матеріалу/ }));
    await user.click(screen.getByRole('option', { name: 'Приховані' }));
    await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ admin: true, isActive: false, page: 1 }), expect.any(AbortSignal)));
  });

  it('restores a hidden material and prevents a second submission while pending', async () => {
    const user = userEvent.setup();
    let complete!: () => void;
    vi.mocked(setDocumentActivation).mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
    vi.mocked(getDocuments).mockResolvedValue({
      items: [{ ...createDocument(), isActive: false }], page: 1, pageSize: 12, totalCount: 1, totalPages: 1
    });
    renderPage(createQueryClient());

    expect(await screen.findByText('Прихований', { exact: true })).toBeVisible();
    const restore = screen.getByRole('button', { name: 'Відновити доступ' });
    await user.dblClick(restore);
    expect(restore).toBeDisabled();
    expect(setDocumentActivation).toHaveBeenCalledExactlyOnceWith('document-id', true);
    complete();
    expect(await screen.findByText('Доступ до матеріалу відновлено.')).toBeVisible();
  });

  it('does not trigger a pending delete mutation twice', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(deleteDocument).mockReturnValueOnce(new Promise(() => undefined));

    renderPage(queryClient);

    await screen.findByText('Пам’ятка з геометрії');
    await user.click(screen.getByRole('button', { name: 'Видалити назавжди' }));
    await user.dblClick(within(screen.getByRole('dialog')).getByRole('button', { name: 'Видалити назавжди' }));

    await waitFor(() => expect(deleteDocument).toHaveBeenCalledTimes(1));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Видаляємо…' })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Скасувати' })).toBeDisabled();
  });

  it('moves to the previous page after deleting the only item on page two', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(getDocuments).mockImplementation(async (filters) => {
      const deleted = vi.mocked(deleteDocument).mock.calls.length > 0;
      return {
        items: filters.page === 1 ? [createDocument()] : deleted ? [] : [
          { ...createDocument(), id: 'page-two-document', title: 'Останній матеріал' }
        ],
        page: filters.page,
        pageSize: 12,
        totalCount: deleted ? 12 : 13,
        totalPages: deleted ? 1 : 2
      };
    });

    renderPage(queryClient);

    await screen.findByText('Пам’ятка з геометрії');
    await user.click(screen.getByRole('button', { name: /2/ }));
    await screen.findByText('Останній матеріал');
    await user.click(screen.getByRole('button', { name: 'Видалити назавжди' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Видалити назавжди' }));

    expect(await screen.findByText('Пам’ятка з геометрії')).toBeInTheDocument();
    await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1 }),
      expect.any(AbortSignal)
    ));
  });

  it('shows the filtered total and requests newest materials first with date filters', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(getDocuments).mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 12,
      totalCount: 4,
      totalPages: 1
    });

    renderPage(queryClient);

    expect(await screen.findByText('Знайдено матеріалів: 4')).toBeInTheDocument();
    expect(screen.getByLabelText('Тема')).toBeVisible();
    expect(screen.getByLabelText('Тип матеріалу')).toBeVisible();
    expect(getDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'CreatedAtDescending', page: 1 }),
      expect.any(AbortSignal)
    );

    await user.type(screen.getByLabelText('Від'), '2026-08-01');

    await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdFrom: '2026-08-01', sort: 'CreatedAtDescending', page: 1 }),
      expect.any(AbortSignal)
    ));
  });

  it('applies quick date ranges to the backend query and clears only date filters', async () => {
    const user = userEvent.setup();
    renderPage(createQueryClient());
    await screen.findByText('Пам’ятка з геометрії');

    await user.click(screen.getByRole('button', { name: 'Останні 7 днів' }));
    const expected = presetDates(7);
    await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdFrom: expected.from, createdTo: expected.to, page: 1 }),
      expect.any(AbortSignal)
    ));

    await user.click(screen.getByRole('button', { name: 'Очистити дати' }));
    await waitFor(() => expect(getDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdFrom: '', createdTo: '', page: 1 }),
      expect.any(AbortSignal)
    ));
  });

  it('shows a clear validation error and does not query an invalid custom range', async () => {
    const user = userEvent.setup();
    renderPage(createQueryClient());
    await screen.findByText('Пам’ятка з геометрії');
    const callsBefore = vi.mocked(getDocuments).mock.calls.length;

    await user.type(screen.getByLabelText('Від'), '2026-09-10');
    await user.type(screen.getByLabelText('До'), '2026-09-09');

    expect(await screen.findByRole('alert')).toHaveTextContent('Дата «До» не може бути раніше за дату «Від».');
    expect(vi.mocked(getDocuments).mock.calls.length).toBeGreaterThanOrEqual(callsBefore);
    expect(vi.mocked(getDocuments).mock.calls.at(-1)?.[0]).not.toEqual(expect.objectContaining({
      createdFrom: '2026-09-10', createdTo: '2026-09-09'
    }));
  });

  it('offers both manual and AI-assisted creation', async () => {
    renderPage(createQueryClient());

    expect(await screen.findByRole('link', { name: 'Додати матеріал' })).toHaveAttribute('href', '/admin/documents/new');
    expect(screen.getByRole('link', { name: 'Додати з AI' })).toHaveAttribute('href', '/admin/documents/ai');
    expect(screen.getByRole('link', { name: 'Змінити порядок' })).toHaveAttribute('href', '/admin/materials/order');
  });

  it('opens the QR dialog for the selected row on a later page and returns focus on Escape', async () => {
    const user = userEvent.setup();
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const id = '12345678-1234-4234-8234-123456789abc';
    vi.mocked(getDocuments).mockImplementation(async (filters) => ({
      items: filters.page === 2 ? [{ ...createDocument(), id, title: 'Завдання з алгебри' }] : [createDocument()],
      page: filters.page, pageSize: 12, totalCount: 13, totalPages: 2
    }));
    try {
      renderPage(createQueryClient());
      await screen.findByText('Пам’ятка з геометрії');
      await user.click(screen.getByRole('button', { name: /2/ }));
      await screen.findByText('Завдання з алгебри');
      const trigger = screen.getByRole('button', { name: 'QR-код' });
      await user.click(trigger);
      const dialog = within(screen.getByRole('dialog', { name: 'QR-код матеріалу' }));
      expect(dialog.getByText('Завдання з алгебри')).toBeVisible();
      expect(dialog.getByRole('link')).toHaveAttribute('href', `https://morozovamath.com/materials/${id}`);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    } finally {
      context.mockRestore();
    }
  });
});

function renderPage(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AdminDocumentsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false }
    }
  });
}

function createDocument() {
  return {
    id: 'document-id',
    title: 'Пам’ятка з геометрії',
    description: 'Основні формули',
    grade: 7,
    topic: 'Геометрія',
    documentType: 'Memo' as const,
    originalFileName: 'geometry.pdf',
    contentType: 'application/pdf',
    fileSize: 1024,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    downloadCount: 3,
    displayOrder: 0
  };
}
