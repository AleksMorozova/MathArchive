import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import VisibilityIcon from '@mui/icons-material/Visibility';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import QrCodeIcon from '@mui/icons-material/QrCode';
import { Box, Button, Card, CardContent, Chip, MenuItem, TextField, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Pagination, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography, useMediaQuery } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getApiErrorMessage, isApiError } from '../../api/apiErrors';
import { deleteDocument, getDocumentActivationCounts, setDocumentActivation } from '../../api/documentsApi';
import { queryKeys } from '../../api/queryKeys';
import { CreatedDateFields, FiltersBar } from '../../components/FiltersBar';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateView';
import { documentTypeLabels } from '../../constants/documentTypes';
import { useDocuments, useTopics } from '../../hooks/useDocuments';
import type { DocumentDto, DocumentFilters } from '../../types/documents';
import { formatDate } from '../../utils/format';
import { presetDates } from '../../utils/analyticsDates';
import { MaterialQrDialog } from './MaterialQrDialog';

type MaterialActionProps = {
  document: DocumentDto;
  onDelete: (document: DocumentDto) => void;
  onQr: (document: DocumentDto) => void;
  onActivation: (document: DocumentDto) => void;
  busy: boolean;
};

function formatGradeLabel(grade: number | null, trainerGrades?: number[]) {
  if (trainerGrades?.length) return `Класи: ${trainerGrades.join(', ')}`;
  return grade === null ? 'Загальний матеріал' : `${grade} клас`;
}

const initialFilters: DocumentFilters = {
  admin: true,
  page: 1,
  pageSize: 12,
  search: '',
  grade: '',
  createdFrom: '',
  createdTo: '',
  sort: 'CreatedAtDescending'
};

export function AdminDocumentsPage() {
  const location = useLocation();
  const [filters, setFilters] = useState<DocumentFilters>(initialFilters);
  const [deleteTarget, setDeleteTarget] = useState<DocumentDto | null>(null);
  const [hideTarget, setHideTarget] = useState<DocumentDto | null>(null);
  const [qrTarget, setQrTarget] = useState<DocumentDto | null>(null);
  const [message, setMessage] = useState((location.state as { message?: string } | null)?.message ?? '');
  const isMobile = useMediaQuery('(max-width:900px)');
  const needsCards = useMediaQuery('(max-width:1100px)');
  const queryClient = useQueryClient();
  const hasDateFilter = Boolean(filters.createdFrom || filters.createdTo);
  const hasInvalidDateRange = Boolean(filters.createdFrom && filters.createdTo && filters.createdFrom > filters.createdTo);
  const documents = useDocuments(filters, !hasInvalidDateRange);
  const topics = useTopics(true);
  const lastPage = documents.data ? Math.max(1, documents.data.totalPages) : undefined;
  useEffect(() => {
    if (lastPage !== undefined && filters.page > lastPage) {
      setFilters((current) => current === filters ? { ...current, page: lastPage } : current);
    }
  }, [filters, lastPage]);
  const counts = useQuery({
    queryKey: queryKeys.documentActivationCounts,
    queryFn: getDocumentActivationCounts
  });

  const activation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => setDocumentActivation(id, isActive),
    onSuccess: async (_data, { id, isActive }) => {
      setHideTarget(null);
      setMessage(isActive ? 'Доступ до матеріалу відновлено.' : 'Матеріал приховано.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.document(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.topics })
      ]);
    },
    onError: async (error, { id }) => {
      if (isApiError(error) && error.status === 404) {
        setHideTarget(null);
        queryClient.removeQueries({ queryKey: queryKeys.document(id) });
        await queryClient.invalidateQueries({ queryKey: ['documents'] });
      }
    }
  });
  const deleteMutation = useMutation({
    mutationFn: deleteDocument,
    onSuccess: async (_data, deletedId) => {
      setMessage('Матеріал успішно видалено');
      setDeleteTarget(null);
      queryClient.removeQueries({ queryKey: queryKeys.document(deletedId) });
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
    }
  });

  const busy = activation.isPending || deleteMutation.isPending;
  const changeActivation = (document: DocumentDto) => {
    if (busy) return;
    setMessage('');
    activation.reset();
    if (document.isActive === false) activation.mutate({ id: document.id, isActive: true });
    else setHideTarget(document);
  };
  const actions = { onQr: setQrTarget, onDelete: setDeleteTarget, onActivation: changeActivation, busy };

  const updateFilters = (next: Partial<DocumentFilters>) => setFilters((current) => ({ ...current, ...next, page: next.page ?? 1 }));

  const datePresets = (
    <Stack direction="row" flexWrap="wrap" gap={1} alignItems="center">
      {!isMobile && <Typography color="text.secondary">Дата додавання:</Typography>}
      <Button
        variant={isDatePresetActive(filters, 1) ? 'contained' : 'outlined'}
        onClick={() => updateFilters(datePreset(1))}
      >
        Сьогодні
      </Button>
      <Button
        variant={isDatePresetActive(filters, 7) ? 'contained' : 'outlined'}
        onClick={() => updateFilters(datePreset(7))}
      >
        Останні 7 днів
      </Button>
      <Button
        onClick={() => updateFilters({ createdFrom: '', createdTo: '' })}
        disabled={!hasDateFilter}
      >
        Очистити дати
      </Button>
    </Stack>
  );

  return (
    <Stack className="admin-materials" gap={isMobile ? 1.5 : 3}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={isMobile ? 1 : 2}>
        <Typography component="h1" variant={isMobile ? 'h4' : 'h3'}>Матеріали</Typography>
        <Stack direction="row" flexWrap="wrap" gap={1}>
          {!isMobile && <Button component={Link} to="/admin/materials/order" startIcon={<SwapVertIcon />} variant="outlined">Змінити порядок</Button>}
          <Button component={Link} to="/admin/documents/new" startIcon={<AddIcon />} variant="contained">Додати матеріал</Button>
          {!isMobile && <Button component={Link} to="/admin/documents/ai" startIcon={<AutoAwesomeIcon />} variant="outlined">Додати з AI</Button>}
        </Stack>
      </Stack>
      {message && <Box className="success-message" role="status">{message}</Box>}
      {deleteMutation.isError && <Box className="error-message">{getApiErrorMessage(deleteMutation.error, 'Не вдалося видалити матеріал.')}</Box>}
      {activation.isError && !hideTarget && <Box className="error-message" role="alert">{getApiErrorMessage(activation.error, 'Не вдалося змінити доступ до матеріалу.')}</Box>}
      {counts.data && (
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Chip label={`Усього матеріалів: ${counts.data.total}`} />
          <Chip label={`Активні матеріали: ${counts.data.active}`} />
          <Chip label={`Приховані матеріали: ${counts.data.hidden}`} />
        </Stack>
      )}
      <TextField select label="Статус матеріалу" size="small" sx={{ alignSelf: 'flex-start', minWidth: 160 }}
        value={filters.isActive === undefined ? 'all' : String(filters.isActive)}
        onChange={(event) => updateFilters({ isActive: event.target.value === 'all' ? undefined : event.target.value === 'true' })}>
        <MenuItem value="all">Усі</MenuItem>
        <MenuItem value="true">Активні</MenuItem>
        <MenuItem value="false">Приховані</MenuItem>
      </TextField>
      {!isMobile && datePresets}
      <FiltersBar
        filters={filters}
        topics={topics.data ?? []}
        onChange={updateFilters}
        onClear={() => setFilters(initialFilters)}
        showCreatedDate={!isMobile}
        compact={isMobile}
      />
      {isMobile && (
        <Stack direction="row" gap={1} flexWrap="wrap" className="admin-material-secondary">
          <details>
            <summary>Дата додавання{hasDateFilter ? ' · вибрано' : ''}</summary>
            {datePresets}
            <Stack direction="row" gap={1} mt={1} sx={{ '& > *': { minWidth: 0, flex: 1 } }}>
              <CreatedDateFields filters={filters} onChange={updateFilters} />
            </Stack>
          </details>
          <details>
            <summary>Інші дії</summary>
            <Stack gap={1} alignItems="flex-start">
              <Button component={Link} to="/admin/materials/order" startIcon={<SwapVertIcon />}>Змінити порядок</Button>
              <Button component={Link} to="/admin/documents/ai" startIcon={<AutoAwesomeIcon />}>Додати з AI</Button>
            </Stack>
          </details>
        </Stack>
      )}
      {hasInvalidDateRange && <Box className="error-message" role="alert">Дата «До» не може бути раніше за дату «Від».</Box>}
      {documents.isLoading && <LoadingState />}
      {documents.isError && <ErrorState message={getApiErrorMessage(documents.error)} />}
      {documents.data && <Typography color="text.secondary">Знайдено матеріалів: {documents.data.totalCount}</Typography>}
      {documents.data && documents.data.items.length === 0 && <EmptyState />}
      {documents.data && documents.data.items.length > 0 && (
        <>
          {isMobile || needsCards ? (
            <Stack gap={2}>
              {documents.data.items.map((document) => <AdminCard key={document.id} document={document} {...actions} />)}
            </Stack>
          ) : (
            <Table className="admin-table">
              <TableHead>
                <TableRow>
                  <TableCell>Назва</TableCell>
                  <TableCell>Клас</TableCell>
                  <TableCell>Тема</TableCell>
                  <TableCell>Тип</TableCell>
                  <TableCell>Дата додавання</TableCell>
                  <TableCell>Завантаження</TableCell>
                  <TableCell>Дії</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {documents.data.items.map((document) => (
                  <TableRow key={document.id}>
                    <TableCell><Stack gap={0.5} alignItems="flex-start">{document.title}<Status document={document} /></Stack></TableCell>
                    <TableCell>{formatGradeLabel(document.grade, document.trainerGrades)}</TableCell>
                    <TableCell>{document.topic}</TableCell>
                    <TableCell>{documentTypeLabels[document.documentType]}</TableCell>
                    <TableCell>{formatDate(document.createdAt)}</TableCell>
                    <TableCell>{document.downloadCount}</TableCell>
                    <TableCell>
                      <Actions document={document} {...actions} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {documents.data.totalPages > 1 && (
            <Pagination count={documents.data.totalPages} page={documents.data.page} onChange={(_, page) => updateFilters({ page })} color="primary" />
          )}
        </>
      )}
      <Dialog open={!!hideTarget} onClose={() => !activation.isPending && setHideTarget(null)}>
        <DialogTitle>Приховати матеріал?</DialogTitle>
        <DialogContent>
          Матеріал більше не відображатиметься на сайті та не використовуватиметься AI-помічником. Файл, налаштування та статистика залишаться збереженими.
          {activation.isError && <Box className="error-message" role="alert">{getApiErrorMessage(activation.error, 'Не вдалося приховати матеріал.')}</Box>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHideTarget(null)} disabled={activation.isPending}>Скасувати</Button>
          <Button variant="contained" disabled={activation.isPending}
            onClick={() => hideTarget && !activation.isPending && activation.mutate({ id: hideTarget.id, isActive: false })}>
            {activation.isPending ? 'Приховуємо…' : 'Приховати матеріал'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!deleteTarget} onClose={() => {
        if (!deleteMutation.isPending) {
          setDeleteTarget(null);
        }
      }}>
        <DialogTitle>Видалити матеріал назавжди?</DialogTitle>
        <DialogContent>Цю дію неможливо скасувати. Файл також буде видалено зі сховища.</DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={busy}>Скасувати</Button>
          {deleteTarget && deleteTarget.isActive !== false && (
            <Button disabled={busy} onClick={() => {
              setDeleteTarget(null);
              changeActivation(deleteTarget);
            }}>Приховати матеріал</Button>
          )}
          <Button
            color="error"
            variant="contained"
            disabled={deleteMutation.isPending}
            onClick={() => deleteTarget && !deleteMutation.isPending && deleteMutation.mutate(deleteTarget.id)}
          >
            {deleteMutation.isPending ? 'Видаляємо…' : 'Видалити назавжди'}
          </Button>
        </DialogActions>
      </Dialog>
      {qrTarget && <MaterialQrDialog material={qrTarget} onClose={() => setQrTarget(null)} />}
    </Stack>
  );
}

function datePreset(days: number) {
  const { from, to } = presetDates(days);
  return { createdFrom: from, createdTo: to };
}

function isDatePresetActive(filters: DocumentFilters, days: number) {
  const preset = datePreset(days);
  return filters.createdFrom === preset.createdFrom && filters.createdTo === preset.createdTo;
}

function AdminCard({ document, ...actions }: MaterialActionProps) {
  return (
    <Card>
      <CardContent>
        <Stack gap={1}>
          <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>{document.title}</Typography>
          <Typography color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{formatGradeLabel(document.grade, document.trainerGrades)} · {document.topic} · {documentTypeLabels[document.documentType]}</Typography>
          <Box><Status document={document} /></Box>
          <Actions document={document} {...actions} />
        </Stack>
      </CardContent>
    </Card>
  );
}

function Status({ document }: { document: DocumentDto }) {
  return document.isActive === false
    ? <Chip size="small" label="Прихований" />
    : <Chip size="small" variant="outlined" color="success" label="Активний" />;
}

function Actions({ document, onDelete, onQr, onActivation, busy }: MaterialActionProps) {
  const hidden = document.isActive === false;
  const activationLabel = hidden ? 'Відновити доступ' : 'Приховати';
  return (
    <Stack direction="row" gap={0.5} flexWrap="wrap">
      <IconButton aria-label="Переглянути" component={Link} to={`/admin/documents/${document.id}`}><OpenInNewIcon /></IconButton>
      <IconButton aria-label="Редагувати" component={Link} to={`/admin/documents/${document.id}/edit`}><EditIcon /></IconButton>
      <IconButton aria-label="QR-код" title="QR-код" onClick={() => onQr(document)}><QrCodeIcon /></IconButton>
      <IconButton aria-label={activationLabel} title={activationLabel} disabled={busy} onClick={() => onActivation(document)}>
        {hidden ? <VisibilityIcon /> : <VisibilityOffIcon />}
      </IconButton>
      <IconButton sx={{ ml: 1 }} color="error" aria-label="Видалити назавжди" title="Видалити назавжди" disabled={busy} onClick={() => onDelete(document)}><DeleteIcon /></IconButton>
    </Stack>
  );
}
