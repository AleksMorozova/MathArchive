import { Alert, Box, Button, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { createReconciliationRun, getBillingImports, getReconciliationRuns, getReconciliationScope } from '../../api/aiReconciliationApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import type { ComparisonStatus, ReconciliationFilter, ReconciliationQuery, ReconciliationRun } from '../../types/aiReconciliation';
import { AiBillingEvidence, AiBillingImport, currency } from './AiBillingImport';
import { AiReconciliationDetail, comparisonLabels, ReconciliationMetrics } from './AiReconciliationDetail';
import { Dashboard, DashboardSection, DateControls } from './AiDashboard';

const dayMs = 86_400_000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysFrom = (date: string, days: number) => utcDay(Date.parse(date) + days * dayMs);
const providerChoices = [{ value: 'OpenAI', label: 'OpenAI' }];
const dateHeaders = ['Період UTC', 'Проєкт / сфера'];

function PageControls({ page, more, change }: { page: number; more: boolean; change: (page: number) => void }) {
  return (page > 1 || more) && <Stack direction="row" gap={1} alignItems="center">
    <Button disabled={page === 1} onClick={() => change(page - 1)}>Попередня</Button>
    <Typography variant="body2">Сторінка {page}</Typography>
    <Button disabled={!more} onClick={() => change(page + 1)}>Наступна</Button>
  </Stack>;
}

export function AiReconciliationPage() {
  const client = useQueryClient();
  const [dates, setDates] = useState(() => ({ from: utcDay(Date.now() - 30 * dayMs), to: utcDay(Date.now() - dayMs) }));
  const [organization, setOrganization] = useState<string>();
  const [project, setProject] = useState<string>();
  const [provider, setProvider] = useState('OpenAI');
  const [model, setModel] = useState('');
  const [operation, setOperation] = useState('');
  const [status, setStatus] = useState<ComparisonStatus | ''>('');
  const [filter, setFilter] = useState<ReconciliationFilter>({});
  const [reportPage, setReportPage] = useState(1);
  const [runPage, setRunPage] = useState(1);
  const [latest, setLatest] = useState<ReconciliationRun>();
  const [detail, setDetail] = useState<string>();
  const [evidence, setEvidence] = useState<string>();
  const scope = useQuery({ queryKey: ['ai-reconciliation', 'scope'], queryFn: ({ signal }) => getReconciliationScope(signal) });
  const reportFilter = { from: filter.from, toExclusive: filter.toExclusive, provider: filter.provider,
    organization: filter.organization, project: filter.project, page: reportPage };
  const runFilter = { ...filter, page: runPage };
  const reports = useQuery({ queryKey: ['ai-reconciliation', 'imports', reportFilter],
    queryFn: ({ signal }) => getBillingImports(reportFilter, signal) });
  const runs = useQuery({ queryKey: ['ai-reconciliation', 'runs', runFilter],
    queryFn: ({ signal }) => getReconciliationRuns(runFilter, signal) });
  const run = useMutation({ mutationFn: createReconciliationRun, onSuccess: result => {
    setLatest(result);
    setRunPage(1);
    return client.invalidateQueries({ queryKey: ['ai-reconciliation', 'runs'] });
  } });
  const org = organization ?? scope.data?.organization ?? '';
  const projectId = project ?? scope.data?.project ?? '';
  const hasDates = !!dates.from && !!dates.to && dates.from <= dates.to;
  const query = (): ReconciliationQuery => ({
    from: dates.from, toExclusive: daysFrom(dates.to, 1), provider, organization: org.trim(),
    project: projectId.trim() || null, model: model.trim() || null, operation: operation.trim() || null,
  });

  return <Dashboard title="Звірка витрат AI" description="Зіставлення розрахунків MathArchive з імпортованими звітами постачальника за днями UTC.">
    <Box><Button component={Link} to="/admin/ai-usage">Використання AI</Button></Box>
    <DashboardSection title="Імпорт звіту">
      <AiBillingImport onCommitted={() => {
        setReportPage(1);
        void client.invalidateQueries({ queryKey: ['ai-reconciliation', 'imports'] });
        void client.invalidateQueries({ queryKey: ['ai-reconciliation', 'evidence'] });
      }} />
    </DashboardSection>
    <DashboardSection title="Період і сфера">
      {scope.isError && <Alert severity="error">{getApiErrorMessage(scope.error)}</Alert>}
      {scope.data && (!scope.data.project || !scope.data.from || !scope.data.toExclusive)
        ? <Alert severity="info">Для порівняння сум укажіть у конфігурації підтверджений проєкт MathArchive і період його використання.</Alert>
        : scope.data && <Typography variant="body2">Підтверджено для MathArchive: {scope.data.organization} / {scope.data.project} · {scope.data.from} → {scope.data.toExclusive} UTC.</Typography>}
      <DateControls utc from={dates.from} to={dates.to} onDate={(field, value) => setDates(current => ({ ...current, [field]: value }))}
        onPreset={days => setDates({ from: utcDay(Date.now() - (days - 1) * dayMs), to: utcDay(Date.now()) })} />
      <Box sx={{ display: 'grid', gap: 1.25, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,160px),1fr))' }}>
        <TextField size="small" select label="Постачальник" value={provider} onChange={e => setProvider(e.target.value)}>
          {providerChoices.map(item => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
        </TextField>
        <TextField size="small" label="Організація" value={org} onChange={e => setOrganization(e.target.value)} inputProps={{ maxLength: 80 }} />
        <TextField size="small" label="Проєкт" value={projectId} onChange={e => setProject(e.target.value)} inputProps={{ maxLength: 80 }} />
        <TextField size="small" label="Модель" value={model} onChange={e => setModel(e.target.value)} inputProps={{ maxLength: 120 }} />
        <TextField size="small" label="Операція" value={operation} onChange={e => setOperation(e.target.value)} inputProps={{ maxLength: 80 }} />
        <TextField size="small" select label="Стан звірки" value={status} onChange={e => setStatus(e.target.value as ComparisonStatus | '')}>
          <MenuItem value="">Усі стани</MenuItem>
          {Object.entries(comparisonLabels).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
        </TextField>
      </Box>
      <Stack direction="row" gap={1} flexWrap="wrap">
        <Button variant="contained" disabled={run.isPending || !hasDates || !org.trim() ||
          Date.parse(dates.to) - Date.parse(dates.from) >= 92 * dayMs} onClick={() => run.mutate(query())}>
          {run.isPending ? 'Звіряємо…' : 'Виконати звірку'}
        </Button>
        <Button disabled={!hasDates} onClick={() => {
          const values = query();
          setFilter({ ...values, organization: values.organization || undefined, status: status || undefined });
          setReportPage(1);
          setRunPage(1);
        }}>Фільтрувати історію</Button>
        <Button onClick={() => { setFilter({}); setReportPage(1); setRunPage(1); }}>Скинути фільтри історії</Button>
      </Stack>
      {run.isError && <Alert severity="error">{getApiErrorMessage(run.error)}</Alert>}
    </DashboardSection>
    {latest && <DashboardSection title="Результат звірки">
      <ReconciliationMetrics result={latest.result} />
      <Box><Button onClick={() => setDetail(latest.id)}>Деталі звірки</Button></Box>
    </DashboardSection>}
    <DashboardSection title="Імпортовані звіти">
      {reports.isLoading && <Typography>Завантажуємо…</Typography>}
      {reports.isError && <Alert severity="error">{getApiErrorMessage(reports.error)}</Alert>}
      {reports.data?.length === 0 && <Typography>Імпортованих звітів немає.</Typography>}
      {!!reports.data?.length && <TableContainer>
        <Table size="small" aria-label="Імпортовані звіти">
          <TableHead><TableRow>{[...dateHeaders, 'Джерело', 'За звітом постачальника', 'Версія'].map(label => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
          <TableBody>{reports.data.map(row => <TableRow key={row.id}>
            <TableCell>{row.summary.from} → {row.summary.toExclusive}</TableCell>
            <TableCell>{row.summary.provider} · {row.summary.organization} / {row.summary.project ?? 'без проєкту'}</TableCell>
            <TableCell><Button onClick={() => setEvidence(row.id)} sx={{ textTransform: 'none' }}>{row.summary.sourceReference}</Button></TableCell>
            <TableCell>{currency(row.summary.amount, row.summary.currency)}</TableCell>
            <TableCell>{row.active ? 'Чинна' : 'Попередня'} · {row.summary.complete ? 'Повна' : 'Попередні дані'}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </TableContainer>}
      <PageControls page={reportPage} more={reports.data?.length === 20} change={setReportPage} />
    </DashboardSection>
    <DashboardSection title="Історія звірок">
      {runs.isLoading && <Typography>Завантажуємо…</Typography>}
      {runs.isError && <Alert severity="error">{getApiErrorMessage(runs.error)}</Alert>}
      {runs.data?.length === 0 && <Typography>Звірок за цими фільтрами немає.</Typography>}
      {!!runs.data?.length && <TableContainer>
        <Table size="small" aria-label="Історія звірок">
          <TableHead><TableRow>{[...dateHeaders, 'Розраховано MathArchive', 'За звітом постачальника', 'Стан звірки'].map(label => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
          <TableBody>{runs.data.map(row => <TableRow key={row.id}>
            <TableCell>{row.query.from} → {row.query.toExclusive}</TableCell>
            <TableCell>{[row.query.organization, row.query.project ?? 'без проєкту', row.query.model, row.query.operation].filter(Boolean).join(' / ')}</TableCell>
            <TableCell>{row.result.local?.knownUsd == null ? '—' : currency(row.result.local.knownUsd, 'USD')}</TableCell>
            <TableCell>{row.result.external.map(item => currency(item.amount, item.currency)).join(' / ') || '—'}</TableCell>
            <TableCell><Button onClick={() => setDetail(row.id)}>{comparisonLabels[row.result.status]}</Button></TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </TableContainer>}
      <PageControls page={runPage} more={runs.data?.length === 20} change={setRunPage} />
    </DashboardSection>
    {detail && <AiReconciliationDetail key={detail} id={detail} close={() => setDetail(undefined)} openReport={setEvidence} />}
    {evidence && <AiBillingEvidence key={evidence} id={evidence} close={() => setEvidence(undefined)} openReport={setEvidence} />}
  </Dashboard>;
}

