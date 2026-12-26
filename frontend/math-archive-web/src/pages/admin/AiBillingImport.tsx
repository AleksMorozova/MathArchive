import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { confirmBillingImport, getBillingEvidence, previewBillingImport } from '../../api/aiReconciliationApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import type { ImportPreview } from '../../types/aiReconciliation';

const issueLabels: Record<string, string> = {
  FileSize: 'Потрібен непорожній файл до 1 МіБ.', Format: 'Перевірте структуру шаблону JSON.',
  DuplicateProperty: 'Повторюється назва поля JSON.', RowLimit: 'Дозволено від 1 до 4 000 рядків.',
  DailyRowLimit: 'Дозволено до 250 рядків на день.', ReportFields: 'Перевірте версію, джерело, сферу та дати звіту.',
  Currency: 'Валюта не підтримується.', RowFields: 'Некоректна дата, сума, назва або одиниця виміру.',
  DuplicateRow: 'Повторюється ключ рядка.', MissingDays: 'У повному звіті потрібен рядок за кожен день UTC.',
};

export const currency = (amount: number, code: string) =>
  new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 12 }).format(amount) + ' ' + code;

export function AiBillingImport({ onCommitted }: { onCommitted: () => void }) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<ImportPreview>();
  const [committed, setCommitted] = useState(false);
  const [fileError, setFileError] = useState('');
  const inspect = useMutation({
    mutationFn: previewBillingImport,
    onSuccess: setPreview,
  });
  const commit = useMutation({
    mutationFn: ({ file, preview }: { file: File; preview: ImportPreview }) => confirmBillingImport(file, preview),
    onSuccess: result => {
      setCommitted(result.state !== 'Duplicate');
      setPreview(result);
      onCommitted();
    },
  });
  const pending = inspect.isPending || commit.isPending;
  const ready = !committed && (preview?.state === 'Ready' || preview?.state === 'Revision');
  return <Stack gap={1.5}>
    <Typography variant="body2" color="text.secondary">Нормалізований JSON, до 1 МіБ. Використовуйте ідентифікатори звітності та посилання на джерело без ключів доступу.</Typography>
    <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
      <Button component="label" variant="outlined" disabled={pending}>
        Обрати JSON
        <input aria-label="Файл звіту JSON" type="file" accept=".json,application/json" disabled={pending} hidden
          onChange={event => {
            const next = event.target.files?.[0];
            if (!next) return;
            inspect.reset();
            commit.reset();
            setPreview(undefined);
            setCommitted(false);
            const valid = next.name.toLowerCase().endsWith('.json') && next.size > 0 && next.size <= 1024 * 1024;
            setFileError(valid ? '' : 'Оберіть непорожній файл JSON до 1 МіБ.');
            setFile(valid ? next : undefined);
            event.target.value = '';
          }} />
      </Button>
      {file && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{file.name}</Typography>}
      <Button disabled={!file || pending} onClick={() => {
        if (!file) return;
        setPreview(undefined);
        setCommitted(false);
        commit.reset();
        inspect.mutate(file);
      }}>{inspect.isPending ? 'Перевіряємо…' : 'Переглянути імпорт'}</Button>
    </Stack>
    {fileError && <Alert severity="error">{fileError}</Alert>}
    {(inspect.isError || commit.isError) && <Alert severity="error">{getApiErrorMessage(inspect.error ?? commit.error)}</Alert>}
    {preview && <Box>
      <Typography variant="body2">Коректні рядки: {preview.validRows} · Некоректні: {preview.invalidRows} · Повтори: {preview.duplicateRows}</Typography>
      {preview.report && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {preview.report.from} → {preview.report.toExclusive} UTC · {preview.report.provider} · {preview.report.organization}
        {' / '}{preview.report.project ?? 'без проєкту'} · {preview.state === 'Invalid' ? 'Сума коректних рядків: ' : ''}{currency(preview.report.amount, preview.report.currency)}
        {' · '}{preview.report.complete ? 'Закриті дні' : 'Попередні дані'}
        {' · Моделі: '}{preview.report.models.join(', ') || '—'}{' · Операції: '}{preview.report.operations.join(', ') || '—'}
      </Typography>}
    </Box>}
    {preview?.issues.length ? <Alert severity="error">
      <Box component="ul" sx={{ my: 0, pl: 2 }}>
        {preview.issues.map(({ row, code }, index) =>
          <li key={index}>{row == null ? '' : `Рядок ${row}. `}{issueLabels[code] ?? 'Некоректні дані.'}</li>)}
      </Box>
    </Alert> : null}
    {preview?.state === 'Duplicate' && <Alert severity="info">Ці дані вже імпортовано.</Alert>}
    {preview?.state === 'Overlap' && <Alert severity="warning">Період частково перетинається з чинним звітом. Потрібен окремий або той самий період.</Alert>}
    {!committed && preview?.state === 'Revision' && <Alert severity="warning">Ця версія замінить чинний звіт для того самого періоду. Попередня версія буде доступна в історії.</Alert>}
    {committed && <Alert severity="success">Звіт імпортовано.</Alert>}
    {ready && <Box><Button variant="contained" disabled={pending} onClick={() => {
      if (file && preview) commit.mutate({ file, preview });
    }}>{commit.isPending ? 'Імпортуємо…' : 'Підтвердити імпорт'}</Button></Box>}
  </Stack>;
}

export function AiBillingEvidence({ id, close, openReport }: { id: string; close: () => void; openReport: (id: string) => void }) {
  const evidence = useQuery({
    queryKey: ['ai-reconciliation', 'evidence', id],
    queryFn: ({ signal }) => getBillingEvidence(id, signal),
  });
  const data = evidence.data;
  return <Dialog open onClose={close} fullWidth maxWidth="md">
    <DialogTitle>Докази зі звіту постачальника</DialogTitle>
    <DialogContent>
      <Stack gap={1}>
        {evidence.isLoading && <Typography>Завантажуємо…</Typography>}
        {evidence.isError && <Alert severity="error">{getApiErrorMessage(evidence.error)}</Alert>}
        {data && <>
          <Typography sx={{ overflowWrap: 'anywhere' }}>{data.import.summary.sourceReference} · {data.import.actor} · {data.import.importedAt}</Typography>
          <Typography variant="body2">{data.import.summary.from} → {data.import.summary.toExclusive} UTC · {data.import.active ? 'Чинна версія' : 'Попередня версія'}</Typography>
          <Box component="details" sx={{ overflowWrap: 'anywhere', typography: 'caption' }}>
            <summary>Контрольні суми</summary>
            <Typography variant="caption" component="p">SHA-256 файлу · {data.import.sourceChecksum}</Typography>
            <Typography variant="caption" component="p">SHA-256 нормалізованих даних · {data.import.checksum}</Typography>
          </Box>
          {data.import.supersedes && <Box><Button onClick={() => openReport(data.import.supersedes!)}>Відкрити попередню версію</Button></Box>}
          <TableContainer sx={{ maxHeight: 420 }}>
            <Table size="small" stickyHeader aria-label="Рядки звіту">
              <TableHead><TableRow>{['Дата UTC', 'Позиція', 'Модель / операція', 'Обсяг', 'Сума'].map(label => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
              <TableBody>{data.rows.map((row, index) => <TableRow key={index}>
                <TableCell>{row.day}</TableCell><TableCell>{row.lineItem}</TableCell>
                <TableCell>{[row.model, row.operation].filter(Boolean).join(' / ') || '—'}</TableCell>
                <TableCell>{row.quantity == null ? '—' : `${row.quantity} ${row.unit}`}</TableCell>
                <TableCell>{currency(row.amount, data.import.summary.currency)}</TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </TableContainer>
        </>}
      </Stack>
    </DialogContent>
    <DialogActions><Button onClick={close}>Закрити</Button></DialogActions>
  </Dialog>;
}

