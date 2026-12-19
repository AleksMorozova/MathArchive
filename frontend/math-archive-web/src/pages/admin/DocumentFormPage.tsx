import { zodResolver } from '@hookform/resolvers/zod';
import AttachFileRoundedIcon from '@mui/icons-material/AttachFileRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { Alert, Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { documentFormData, documentFormSchema, type DocumentForm } from './documentForm';
import { fieldNameFromProblemDetails, getApiErrorMessage, hasValidationErrors, isApiError } from '../../api/apiErrors';
import { createDocument, getTrainerLimits, updateDocument } from '../../api/documentsApi';
import { queryKeys } from '../../api/queryKeys';
import { ErrorState, LoadingState } from '../../components/StateView';
import { documentTypeOptions } from '../../constants/documentTypes';
import { schoolGrades } from '../../constants/grades';
import { useDocument } from '../../hooks/useDocuments';

interface DocumentFormPageProps {
  mode: 'create' | 'edit';
  reconciliation?: { id: string; updatedAt: string; file?: File; hash?: string; onSaved: () => void; onCancel: () => void };
}

export function DocumentFormPage({ mode, reconciliation }: DocumentFormPageProps) {
  const params = useParams();
  const id = reconciliation?.id ?? params.id;
  const navigate = useNavigate();
  const location = useLocation();
  const initialFile = mode === 'create' ? (location.state as { file?: File } | null)?.file : undefined;
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const hydratedDocument = useRef<{ id: string; updatedAt: string } | null>(null);
  const uploadId = useRef<string | null>(null);
  const submitting = useRef(false);
  const documentQuery = useDocument(id ?? '', true);
  const existing = mode === 'edit' ? documentQuery.data : undefined;

  const limits = useQuery({ queryKey: ['trainer-limits'], queryFn: getTrainerLimits });
  const maximumTrainerSize = limits.data?.maximumFileSize ?? 1024 * 1024;
  const formSchema = documentFormSchema(mode, maximumTrainerSize);

  const form = useForm<DocumentForm>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: '',
      description: '',
      materialScope: 'grade',
      trainerGrades: [],
      trainerPublished: true,
      grade: null,
      topic: '',
      documentType: '',
      file: initialFile
    }
  });

  useEffect(() => {
    if (existing && hydratedDocument.current?.id !== existing.id) {
      form.reset({
        title: existing.title,
        description: existing.description ?? '',
        materialScope: existing.grade === null ? 'general' : 'grade',
        grade: existing.grade,
        trainerGrades: existing.trainerGrades ?? [],
        trainerPublished: existing.trainerPublished ?? true,
        topic: existing.topic,
        documentType: existing.documentType,
        file: reconciliation?.file
      });
      hydratedDocument.current = { id: existing.id, updatedAt: existing.updatedAt };
    }
  }, [existing, form, reconciliation]);

  const materialScope = form.watch('materialScope');
  const selectedFile = form.watch('file');
  const isTrainer = form.watch('documentType') === 'InteractiveTrainer';

  useEffect(() => {
    if (materialScope === 'general') {
      form.setValue('grade', null, { shouldValidate: true });
    }
  }, [form, materialScope]);

  const mutation = useMutation({
    mutationFn: async (values: DocumentForm) => {
      const data = documentFormData(values);
      if (mode === 'create') {
        uploadId.current ??= crypto.randomUUID();
        data.append('uploadId', uploadId.current);
      } else {
        const updatedAt = reconciliation?.updatedAt ?? hydratedDocument.current?.updatedAt;
        if (updatedAt) data.append('expectedUpdatedAt', updatedAt);
        if (reconciliation?.hash && values.file === reconciliation.file) data.append('expectedContentHash', reconciliation.hash);
      }
      return mode === 'create'
        ? createDocument(data, setProgress)
        : updateDocument(id!, data, setProgress);
    },
    onSuccess: async () => {
      setMessage(mode === 'create' ? 'Матеріал успішно додано' : 'Матеріал успішно оновлено');
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
      if (mode === 'edit' && id) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.document(id) });
        if (reconciliation) await queryClient.invalidateQueries({ queryKey: queryKeys.storageAudit });
      }
      if (reconciliation) reconciliation.onSaved();
      else window.setTimeout(() => navigate('/admin/documents'), 600);
    },
    onError: (error) => {
      if (mode === 'edit' && id && isApiError(error) && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.document(id) });
      }
      if (isApiError(error) && hasValidationErrors(error.problem)) {
        for (const [propertyName, messages] of Object.entries(error.problem.errors)) {
          form.setError(fieldNameFromProblemDetails(propertyName) as keyof DocumentForm, {
            type: 'server',
            message: messages[0]
          });
        }
      }
    }
  });

  if (mode === 'edit' && documentQuery.isLoading) {
    return <LoadingState text="Завантажуємо матеріал…" />;
  }

  if (mode === 'edit' && !existing) {
    const error = documentQuery.isError
      ? <ErrorState message={getApiErrorMessage(documentQuery.error, 'Не вдалося завантажити матеріал.')} />
      : <ErrorState title="Матеріал не знайдено" message="Можливо, його було видалено або посилання є неправильним." />;
    return reconciliation ? <Stack gap={2}>{error}<Button onClick={reconciliation.onCancel}>Закрити</Button></Stack> : error;
  }

  return (
    <Box component="form" className="content-panel admin-form" onSubmit={form.handleSubmit(async (values) => {
      if (submitting.current) return;
      if (reconciliation && values.file && !window.confirm('Замінити файл цього матеріалу? Посилання на матеріал збережеться.')) return;
      submitting.current = true;
      setProgress(0);
      try {
        await mutation.mutateAsync(values);
      } catch {
        submitting.current = false;
      }
    })}>
      <Stack gap={2}>
        <Typography variant="h3">{mode === 'create' ? 'Новий матеріал' : 'Редагування матеріалу'}</Typography>
        {message && <Alert severity="success">{message}</Alert>}
        {message && <Alert severity="info">Індексація виконується окремо, коли RAG увімкнений. <Button component="a" href="/admin/assistant">Перевірити статус індексації</Button></Alert>}
        {mutation.isError && <Alert severity="error">{isApiError(mutation.error) && mutation.error.status === 409
          ? (reconciliation ? 'Матеріал змінився. Закрийте форму й запустіть звірку ще раз.'
            : mode === 'edit' ? 'Матеріал змінився. Відкрийте форму заново, щоб отримати актуальну версію.'
            : 'Це завантаження вже було збережено. Перевірте список матеріалів.')
          : getApiErrorMessage(mutation.error, 'Не вдалося зберегти матеріал.')}</Alert>}
        {isTrainer && <Alert severity="info">Самодостатній HTML-файл у UTF-8, до {Math.round(maximumTrainerSize / 1024)} КБ. Зовнішні залежності не підтримуються. Зовнішні ресурси, мережа та сховище браузера недоступні.</Alert>}
        {mode === 'edit' && existing && <Button component="a" href={'/materials/' + existing.id} target="_blank" rel="noopener noreferrer">Переглянути збережений матеріал</Button>}
        {mode === 'edit' && existing && <Typography color="text.secondary">Поточний файл: {existing.originalFileName}</Typography>}
        <TextField label="Назва" {...form.register('title')} error={!!form.formState.errors.title} helperText={form.formState.errors.title?.message} />
        <TextField label="Опис" multiline minRows={4} {...form.register('description')} error={!!form.formState.errors.description} helperText={form.formState.errors.description?.message} />
        {!isTrainer && <Controller
          control={form.control}
          name="materialScope"
          render={({ field }) => (
            <TextField
              select
              label="Призначення"
              value={field.value}
              onChange={(event) => {
                field.onChange(event);
                if (event.target.value === 'general') {
                  form.setValue('grade', null, { shouldValidate: true });
                }
              }}
            >
              <MenuItem value="grade">Матеріал для класу</MenuItem>
              <MenuItem value="general">Загальний матеріал</MenuItem>
            </TextField>
          )}
        />}
        {isTrainer && <Controller control={form.control} name="trainerPublished" render={({ field }) => <FormControlLabel label="Опубліковано" control={<Checkbox checked={field.value} onChange={(_, checked) => field.onChange(checked)} />} />} />}
        {isTrainer && <Controller control={form.control} name="trainerGrades" render={({ field }) => (
          <TextField select label="Класи тренажера" value={field.value} onChange={event => field.onChange(event.target.value)} slotProps={{ select: { multiple: true } }} error={!!form.formState.errors.trainerGrades} helperText={form.formState.errors.trainerGrades?.message}>
            {schoolGrades.map(grade => <MenuItem key={grade} value={grade}>{grade} клас</MenuItem>)}
          </TextField>
        )} />}
        {!isTrainer && materialScope === 'grade' && (
          <Controller
            control={form.control}
            name="grade"
            render={({ field }) => (
              <TextField select label="Клас" value={field.value ?? ''} onChange={(event) => field.onChange(event.target.value === '' ? null : Number(event.target.value))} error={!!form.formState.errors.grade} helperText={form.formState.errors.grade?.message}>
                <MenuItem value="">Оберіть клас</MenuItem>
                {schoolGrades.map((grade) => <MenuItem key={grade} value={grade}>{grade} клас</MenuItem>)}
              </TextField>
            )}
          />
        )}
        <TextField label="Тема" {...form.register('topic')} error={!!form.formState.errors.topic} helperText={form.formState.errors.topic?.message} />
        <TextField select label="Тип матеріалу" value={form.watch('documentType') ?? ''} {...form.register('documentType')} error={!!form.formState.errors.documentType} helperText={form.formState.errors.documentType?.message}>
          <MenuItem value="">Оберіть тип матеріалу</MenuItem>
          {documentTypeOptions.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
        </TextField>
        <Controller
          control={form.control}
          name="file"
          render={({ field: { onChange, value } }) => (
            <Stack gap={1} alignItems="flex-start">
              {!value ? (
                <Button
                  component="label"
                  variant="outlined"
                  className="animated-file-picker"
                  startIcon={<AttachFileRoundedIcon />}
                  disabled={mutation.isPending}
                >
                  Оберіть файл
                  <input hidden type="file" accept={isTrainer ? '.html' : '.pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg'} onChange={(event) => onChange(event.target.files?.[0])} />
                </Button>
              ) : (
                <Box
                  className={`animated-upload-control${mutation.isPending ? ' is-uploading' : ''}${message ? ' is-success' : ''}`}
                  aria-live="polite"
                  sx={mutation.isError ? { borderColor: 'error.main' } : undefined}
                >
                  {mutation.isPending ? (
                    <>
                      <Typography component="span" className="animated-upload-status">Завантаження...</Typography>
                      <Box
                        className={`animated-upload-progress${progress > 0 ? ' is-determinate' : ' is-indeterminate'}`}
                        sx={progress > 0 ? { '--upload-progress': `${progress}%` } : undefined}
                        aria-hidden="true"
                      />
                    </>
                  ) : message ? (
                    <Stack direction="row" alignItems="center" justifyContent="center" gap={1} className="animated-upload-success">
                      <CheckRoundedIcon aria-hidden="true" />
                      <Typography component="span" className="animated-upload-status">Завантажено</Typography>
                    </Stack>
                  ) : (
                    <>
                      <Button
                        component="label"
                        className="animated-upload-file-choice"
                        startIcon={<AttachFileRoundedIcon />}
                        aria-label={`Замінити файл ${value.name}`}
                      >
                        <span className="animated-upload-file-name" title={value.name}>{value.name}</span>
                        <input hidden type="file" accept={isTrainer ? '.html' : '.pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg'} onChange={(event) => onChange(event.target.files?.[0])} />
                      </Button>
                      <Button type="submit" variant="contained">
                        {mutation.isError ? 'Повторити' : 'Завантажити'}
                      </Button>
                    </>
                  )}
                </Box>
              )}
              {form.formState.errors.file?.message && <Typography color="error">{form.formState.errors.file.message}</Typography>}
            </Stack>
          )}
        />
        {reconciliation && <Button type="button" disabled={mutation.isPending} onClick={reconciliation.onCancel}>Закрити</Button>}
        {mode === 'edit' && !selectedFile && (
          <Button type="submit" variant="contained" disabled={mutation.isPending || mutation.isSuccess} sx={{ alignSelf: 'flex-start' }}>
            {mutation.isPending ? 'Зберігаємо…' : 'Зберегти зміни'}
          </Button>
        )}
      </Stack>
    </Box>
  );
}
