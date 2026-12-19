import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocument, getDocument, updateDocument } from '../../api/documentsApi';
import { ApiError } from '../../api/apiErrors';
import { queryKeys } from '../../api/queryKeys';
import { DocumentFormPage } from './DocumentFormPage';

vi.mock('../../api/documentsApi', () => ({
  createDocument: vi.fn(async () => ({ id: 'document-id' })),
  updateDocument: vi.fn(),
  getTrainerLimits: vi.fn(async () => ({ maximumFileSize: 1048576 })),
  getDocument: vi.fn()
}));

describe('DocumentFormPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uploads a trainer once with multiple grades and no single-grade requirement', async () => {
    const user = userEvent.setup();
    renderForm(createQueryClient());
    await user.type(screen.getByLabelText('Назва'), 'Ділення');
    await user.type(screen.getByLabelText('Тема'), 'Натуральні числа');
    await user.click(screen.getByLabelText('Тип матеріалу'));
    await user.click(screen.getByRole('option', { name: 'Інтерактивний тренажер' }));
    await user.click(screen.getByLabelText('Класи тренажера'));
    await user.click(screen.getByRole('option', { name: '5 клас' }));
    await user.click(screen.getByRole('option', { name: '7 клас' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('checkbox', { name: 'Опубліковано' }));
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['<html><body>Trainer</body></html>'], 'test.html', { type: 'text/html' }));
    await user.click(screen.getByRole('button', { name: 'Завантажити' }));
    await waitFor(() => expect(createDocument).toHaveBeenCalledTimes(1));
    const data = vi.mocked(createDocument).mock.calls[0][0];
    expect(data.getAll('trainerGrades')).toEqual(['5', '7']);
    expect(data.get('documentType')).toBe('InteractiveTrainer');
    expect(data.get('trainerPublished')).toBe('false');
    expect(data.get('file')).toBeInstanceOf(File);
  });

  it('transitions from the file picker to the ready state and preserves form validation', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();

    renderForm(queryClient);

    expect(screen.getByRole('button', { name: 'Оберіть файл' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Завантажити' })).not.toBeInTheDocument();
    expect(screen.queryByText('Файл не вибрано')).not.toBeInTheDocument();

    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['content'], 'criteria.pdf', { type: 'application/pdf' })
    );

    expect(screen.getByText('criteria.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Завантажити' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Оберіть файл' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Завантажити' }));

    expect(await screen.findByText('Введіть назву матеріалу')).toBeInTheDocument();
    expect(screen.getByText('Вкажіть тему')).toBeInTheDocument();
    expect(screen.getByText('Оберіть клас')).toBeInTheDocument();
  });

  it('submits a general material without a grade field', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();

    renderForm(queryClient);

    await user.type(screen.getByLabelText('Назва'), 'Критерії оцінювання');
    await user.type(screen.getByLabelText('Тема'), 'Оцінювання');
    await user.click(screen.getByLabelText('Призначення'));
    await user.click(screen.getByRole('option', { name: 'Загальний матеріал' }));
    await user.click(screen.getByLabelText('Тип матеріалу'));
    await user.click(screen.getByRole('option', { name: 'Методичний матеріал' }));

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(['content'], 'criteria.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByRole('button', { name: 'Завантажити' }));

    await waitFor(() => expect(createDocument).toHaveBeenCalled());
    const formData = vi.mocked(createDocument).mock.calls[0][0] as FormData;
    expect(formData.get('title')).toBe('Критерії оцінювання');
    expect(formData.has('grade')).toBe(false);
    expect(formData.get('documentType')).toBe('MethodicalMaterial');
  });

  it('does not submit a pending create mutation twice', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(createDocument).mockReturnValueOnce(new Promise(() => undefined));

    renderForm(queryClient);

    await user.type(screen.getByLabelText('Назва'), 'Критерії оцінювання');
    await user.type(screen.getByLabelText('Тема'), 'Оцінювання');
    await user.click(screen.getByLabelText('Призначення'));
    await user.click(screen.getByRole('option', { name: 'Загальний матеріал' }));
    await user.click(screen.getByLabelText('Тип матеріалу'));
    await user.click(screen.getByRole('option', { name: 'Методичний матеріал' }));
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['content'], 'criteria.pdf', { type: 'application/pdf' })
    );

    await user.dblClick(screen.getByRole('button', { name: 'Завантажити' }));

    await waitFor(() => expect(createDocument).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Завантаження...')).toBeInTheDocument();
  });

  it('shows real upload progress and transitions to the success state', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    let resolveUpload!: (value: ReturnType<typeof createLoadedDocument>) => void;
    vi.mocked(createDocument).mockImplementationOnce((_data, onUploadProgress) => {
      onUploadProgress?.(42);
      return new Promise((resolve) => { resolveUpload = resolve; });
    });

    renderForm(queryClient);
    await fillValidCreateForm(user);
    await user.click(screen.getByRole('button', { name: 'Завантажити' }));

    expect(await screen.findByText('Завантаження...')).toBeInTheDocument();
    expect(document.querySelector('.animated-upload-progress')).toHaveStyle({ '--upload-progress': '42%' });
    expect(screen.queryByRole('button', { name: 'Оберіть файл' })).not.toBeInTheDocument();

    await act(async () => resolveUpload(createLoadedDocument()));
    expect(await screen.findByText('Завантажено')).toBeInTheDocument();
  });

  it('keeps the selected file available for retry after an upload error', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(createDocument).mockRejectedValueOnce(new Error('Upload failed'));

    renderForm(queryClient);
    await fillValidCreateForm(user);
    await user.click(screen.getByRole('button', { name: 'Завантажити' }));

    expect(await screen.findByText('Не вдалося зберегти матеріал.')).toBeInTheDocument();
    expect(screen.getByText('criteria.pdf')).toBeInTheDocument();
    expect(screen.getByLabelText('Назва')).toHaveValue('Критерії оцінювання');
    expect(screen.getByLabelText('Тема')).toHaveValue('Оцінювання');
    vi.mocked(createDocument).mockResolvedValueOnce(createLoadedDocument());
    await user.click(screen.getByRole('button', { name: 'Повторити' }));
    await waitFor(() => expect(createDocument).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(createDocument).mock.calls;
    expect(first[0].get('uploadId')).toMatch(/^[0-9a-f-]{36}$/i);
    expect(retry[0].get('uploadId')).toBe(first[0].get('uploadId'));
  });

  it('shows a loading state instead of the edit form while the document is loading', () => {
    const queryClient = createQueryClient();
    let resolveDocument!: (value: Awaited<ReturnType<typeof getDocument>>) => void;
    vi.mocked(getDocument).mockReturnValueOnce(new Promise((resolve) => {
      resolveDocument = resolve;
    }));

    renderForm(queryClient, 'edit');

    expect(screen.getByText('Завантажуємо матеріал…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Назва')).not.toBeInTheDocument();
    resolveDocument(createLoadedDocument());
  });

  it('shows an error state instead of the edit form when the document cannot be loaded', async () => {
    const queryClient = createQueryClient();
    vi.mocked(getDocument).mockRejectedValueOnce(new Error('Failed to load'));

    renderForm(queryClient, 'edit');

    expect(await screen.findByText('Не вдалося завантажити матеріал.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Назва')).not.toBeInTheDocument();
  });

  it('confirms a reconciled replacement and sends the original ID, version and file hash', async () => {
    const user = userEvent.setup();
    const material = createLoadedDocument();
    vi.mocked(getDocument).mockResolvedValue(material);
    vi.mocked(updateDocument).mockResolvedValueOnce(material);
    const onSaved = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      render(<QueryClientProvider client={createQueryClient()}><MemoryRouter>
        <DocumentFormPage mode="edit" reconciliation={{
          id: material.id, updatedAt: material.updatedAt, hash: 'A'.repeat(64),
          file: new File(['replacement'], 'same.pdf', { type: 'application/pdf' }), onSaved, onCancel: vi.fn()
        }} />
      </MemoryRouter></QueryClientProvider>);

      const submit = await screen.findByRole('button', { name: 'Завантажити' });
      await user.click(submit);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(updateDocument).not.toHaveBeenCalled();
      await user.click(submit);
      await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
      const [id, data] = vi.mocked(updateDocument).mock.calls[0];
      expect(id).toBe(material.id);
      expect(data.get('expectedUpdatedAt')).toBe(material.updatedAt);
      expect(data.get('expectedContentHash')).toBe('A'.repeat(64));
      expect(data.get('title')).toBe(material.title);
      expect(data.get('topic')).toBe(material.topic);
    } finally {
      confirm.mockRestore();
    }
  });

  it('renders edit form values after the document is loaded', async () => {
    const queryClient = createQueryClient();
    vi.mocked(getDocument).mockResolvedValueOnce(createLoadedDocument());

    renderForm(queryClient, 'edit');

    expect(await screen.findByDisplayValue('Пам’ятка з геометрії')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Основні формули')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Геометрія')).toBeInTheDocument();
    expect(screen.getByText('Поточний файл: geometry.pdf')).toBeInTheDocument();
  });

  it('does not overwrite unsaved edit values when document query data changes', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    vi.mocked(getDocument).mockResolvedValueOnce(createLoadedDocument());

    renderForm(queryClient, 'edit');

    const titleInput = await screen.findByDisplayValue('Пам’ятка з геометрії');
    await user.clear(titleInput);
    await user.type(titleInput, 'Моя незбережена назва');

    act(() => {
      queryClient.setQueryData(queryKeys.adminDocument('document-id'), {
        ...createLoadedDocument(),
        title: 'Назва після фонового оновлення',
        updatedAt: '2026-01-02T00:00:00Z'
      });
    });

    expect(screen.getByLabelText('Назва')).toHaveValue('Моя незбережена назва');
    vi.mocked(updateDocument).mockResolvedValueOnce(createLoadedDocument());
    await user.click(screen.getByRole('button', { name: 'Зберегти зміни' }));
    await waitFor(() => expect(updateDocument).toHaveBeenCalled());
    expect(vi.mocked(updateDocument).mock.calls[0][1].get('expectedUpdatedAt')).toBe(createLoadedDocument().updatedAt);
  });

  it('refreshes the cached document after a conflict and preserves the unsaved draft', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    const initial = createLoadedDocument();
    const latest = { ...initial, title: 'Оновлений матеріал', updatedAt: '2026-01-02T00:00:00Z' };
    vi.mocked(getDocument).mockResolvedValueOnce(initial).mockResolvedValueOnce(latest);
    vi.mocked(updateDocument).mockRejectedValueOnce(new ApiError('Conflict', { status: 409 }));

    renderForm(queryClient, 'edit');
    const title = await screen.findByDisplayValue(initial.title);
    await user.clear(title);
    await user.type(title, 'Моя чернетка');
    await user.click(screen.getByRole('button', { name: 'Зберегти зміни' }));

    expect(await screen.findByText(/Матеріал змінився. Відкрийте форму заново/)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.adminDocument(initial.id))).toEqual(latest));
    expect(screen.getByLabelText('Назва')).toHaveValue('Моя чернетка');
  });

  it('invalidates document lists and the edited document detail after a successful update', async () => {
    const user = userEvent.setup();
    const queryClient = createQueryClient();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(getDocument).mockResolvedValue(createLoadedDocument());
    vi.mocked(updateDocument).mockResolvedValueOnce(createLoadedDocument());

    renderForm(queryClient, 'edit');

    await screen.findByDisplayValue('Пам’ятка з геометрії');
    await user.click(screen.getByRole('button', { name: 'Зберегти зміни' }));

    await waitFor(() => expect(updateDocument).toHaveBeenCalled());
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['documents'] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.document('document-id') });
  });

  it('renders the create form without waiting for a document query', () => {
    const queryClient = createQueryClient();

    renderForm(queryClient);

    expect(screen.getByRole('heading', { name: 'Новий матеріал' })).toBeInTheDocument();
    expect(screen.getByLabelText('Назва')).toBeInTheDocument();
    expect(getDocument).not.toHaveBeenCalled();
  });
});

function renderForm(queryClient: QueryClient, mode: 'create' | 'edit' = 'create') {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[mode === 'edit' ? '/admin/documents/document-id/edit' : '/admin/documents/new']}>
        <Routes>
          <Route path="/admin/documents/new" element={<DocumentFormPage mode="create" />} />
          <Route path="/admin/documents/:id/edit" element={<DocumentFormPage mode="edit" />} />
        </Routes>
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

async function fillValidCreateForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Назва'), 'Критерії оцінювання');
  await user.type(screen.getByLabelText('Тема'), 'Оцінювання');
  await user.click(screen.getByLabelText('Призначення'));
  await user.click(screen.getByRole('option', { name: 'Загальний матеріал' }));
  await user.click(screen.getByLabelText('Тип матеріалу'));
  await user.click(screen.getByRole('option', { name: 'Методичний матеріал' }));
  await user.upload(
    document.querySelector('input[type="file"]') as HTMLInputElement,
    new File(['content'], 'criteria.pdf', { type: 'application/pdf' })
  );
}

function createLoadedDocument() {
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
