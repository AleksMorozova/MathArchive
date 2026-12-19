import { Alert, Box, Button, Chip, MenuItem, Pagination, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { getAiUsageHistory, getAiUsageSummary } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { ErrorState, LoadingState } from '../../components/StateView';
import { DashboardSection, MetricBars, Metrics, count, duration, money, successRate } from './AiDashboard';
import type { AiUsageBucket, AiUsageFilters, AiUsageItem } from '../../types/ai';
import { analyticsBoundaries, localDateValue, presetDates } from '../../utils/analyticsDates';

const statusLabels = { Succeeded: 'Успішно', Failed: 'Помилка', TimedOut: 'Час вичерпано', Cancelled: 'Скасовано' } as const;
const initialFilters: AiUsageFilters = { page: 1, pageSize: 20 };
const operationLabels: Record<string, string> = { MaterialAnalysis: 'Аналіз матеріалу', ImagePosterTransformation: 'Обробка зображення', IndexVision: 'OCR', IndexEmbedding: 'Індексація фрагментів' };
function costRows(rows: AiUsageBucket[]) {
  return rows.flatMap(row => row.estimatedCostUsd == null ? [] : [{ label: row.label, value: row.estimatedCostUsd }]);
}
export function usageCsv(items: AiUsageItem[]) {
  const cell = (value: string | number | null) => {
    const text = value == null ? '' : String(value);
    const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [
    ['Дата (UTC)', 'Операція', 'Модель', 'Статус', 'Вхідні токени', 'Вихідні токени', 'Усього токенів', 'Тривалість (мс)', 'Орієнтовна вартість (USD)'],
    ...items.map(row => [row.startedAt, row.operation, row.model, statusLabels[row.status], row.inputTokens,
      row.outputTokens, row.totalTokens, row.durationMilliseconds, row.estimatedCostUsd]),
  ].map(row => row.map(cell).join(',')).join('\r\n');
}


export function AiUsagePage() {
  const [filters, setFilters] = useState(initialFilters);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const summaryFilters = {
    from: filters.from, to: filters.to, status: filters.status,
    model: filters.model, operation: filters.operation
  };
  const summary = useQuery({ queryKey: ['ai-usage', 'summary', summaryFilters], queryFn: ({ signal }) => getAiUsageSummary(summaryFilters, signal) });
  const history = useQuery({ queryKey: ['ai-usage', 'history', filters], queryFn: ({ signal }) => getAiUsageHistory(filters, signal) });
  const update = (next: Partial<AiUsageFilters>) => setFilters((current) => ({ ...current, ...next, page: next.page ?? 1 }));
  const setPreset = (days?: number, currentMonth = false) => {
    const now = new Date();
    const dates = currentMonth ? { from: localDateValue(new Date(now.getFullYear(), now.getMonth(), 1)), to: localDateValue(now) } : presetDates(days ?? 1, now);
    const range = analyticsBoundaries(dates.from, dates.to)!;
    update(range);
  };
  const exportHistory = async () => {
    if (exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setExportError('');
    try {
      const rows: AiUsageItem[] = [];
      let page = 1;
      let pages = 1;
      do {
        const result = await getAiUsageHistory({ ...summaryFilters, page, pageSize: 100 }, controller.signal);
        rows.push(...result.items);
        pages = result.totalPages;
        page++;
      } while (page <= pages);
      const url = URL.createObjectURL(new Blob(['\uFEFF', usageCsv(rows)], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'matharchive-ai-usage.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (!controller.signal.aborted) setExportError(getApiErrorMessage(error));
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  };
  const data = summary.data;
  const breakdown = data?.breakdown;
  return <Stack gap={3}>
    <Typography variant="h3">Використання AI</Typography>
    <DashboardSection title="Фільтри">
    <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} flexWrap="wrap"><Button onClick={() => setPreset(1)}>Сьогодні</Button><Button onClick={() => setPreset(7)}>Останні 7 днів</Button><Button onClick={() => setPreset(undefined, true)}>Поточний місяць</Button></Stack>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,160px),1fr))', gap: 2 }}>
      <TextField type="date" label="Від" InputLabelProps={{ shrink: true }} value={filters.from ? localDateValue(new Date(filters.from)) : ''} onChange={(e) => update({ from: e.target.value ? analyticsBoundaries(e.target.value, e.target.value)?.from : undefined })} />
      <TextField type="date" label="До" InputLabelProps={{ shrink: true }} value={filters.to ? localDateValue(new Date(new Date(filters.to).getTime() - 1)) : ''} onChange={(e) => update({ to: e.target.value ? analyticsBoundaries(e.target.value, e.target.value)?.to : undefined })} />
      <TextField select label="Статус" value={filters.status ?? ''} onChange={(e) => update({ status: e.target.value || undefined })} ><MenuItem value="">Усі</MenuItem>{Object.entries(statusLabels).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>
      <TextField label="Модель" value={filters.model ?? ''} onChange={(e) => update({ model: e.target.value || undefined })} />
      <TextField select label="Операція" value={filters.operation ?? ''} onChange={(e) => update({ operation: e.target.value || undefined })} ><MenuItem value="">Усі</MenuItem>{Object.entries(operationLabels).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>
    </Box>
      <Stack direction="row" flexWrap="wrap" gap={1}><Button onClick={() => setFilters(initialFilters)}>Скинути фільтри</Button>{Object.entries(summaryFilters).some(([, value]) => value) && <Chip size="small" label="Фільтри застосовано" />}</Stack>
    </DashboardSection>
    {summary.isLoading && <LoadingState />}
    {summary.isError && <ErrorState message={getApiErrorMessage(summary.error)} />}
    {data && <>
      {summary.data.limitUsagePercent >= 80 && <Alert severity={summary.data.limitReached ? 'error' : 'warning'}>{summary.data.limitReached ? 'Місячний ліміт використання AI вичерпано.' : 'Використано понад 80% місячного ліміту AI.'}</Alert>}
      <Metrics items={[
        ['Орієнтовна вартість за вибраний період', money(data.estimatedCostUsd)],
        ['Запитів за вибраний період', data.requestsForPeriod],
        ['Частка успішних операцій', successRate(data.succeeded, data.requestsForPeriod)],
        ['Середня тривалість', duration(data.averageDurationMilliseconds)],
      ]} />
      <DashboardSection title="Операції та токени">
        <Metrics items={[['Успішних', data.succeeded], ['Неуспішних', data.failed], ['Вхідних токенів', data.inputTokens], ['Вихідних токенів', data.outputTokens], ['Усього токенів', data.totalTokens]]} />
        <Typography color="text.secondary">Вартість — оцінка застосунку. Резерви бюджету та рахунки провайдера обліковуються окремо.</Typography>
      </DashboardSection>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'repeat(2,minmax(0,1fr))' }, gap: 2 }}>
        {breakdown && <>
          <MetricBars title="Орієнтовна вартість за днями (UTC)" rows={costRows(breakdown.daysUtc)} format={money} />
          <MetricBars title="Операції за днями (UTC)" rows={breakdown.daysUtc.map(row => ({ label: row.label, value: row.requests }))} />
          <MetricBars title="Орієнтовна вартість за операціями" rows={costRows(breakdown.operations).map(row => ({ ...row, label: operationLabels[row.label] ?? row.label }))} format={money} />
          <MetricBars title="Орієнтовна вартість за моделями" rows={costRows(breakdown.models)} format={money} />
        </>}
        <MetricBars title="Розподіл токенів" rows={data.totalTokens ? [{ label: 'Вхідні', value: data.inputTokens }, { label: 'Вихідні', value: data.outputTokens }] : []} />
        <MetricBars title="Результати операцій" rows={data.requestsForPeriod ? [{ label: 'Успішні', value: data.succeeded }, { label: 'Неуспішні', value: data.failed }] : []} />
      </Box>
    </>}
    <DashboardSection title="Історія операцій">
    <Button sx={{ alignSelf: 'start' }} onClick={exportHistory} disabled={exporting || !history.data?.totalCount}>{exporting ? 'Експортуємо…' : 'Експортувати CSV'}</Button>
    {exportError && <Alert severity="error">{exportError}</Alert>}
    {history.data?.totalCount === 0 && <Typography>За цими фільтрами операцій немає.</Typography>}
    {history.isLoading && <LoadingState />}
    {history.isError && <ErrorState message={getApiErrorMessage(history.error)} />}
    {history.data && <Box sx={{ overflowX: 'auto' }}><Table className="admin-table"><TableHead><TableRow><TableCell>Дата і час</TableCell><TableCell>Операція</TableCell><TableCell>Модель</TableCell><TableCell>Статус</TableCell><TableCell>Вхідні</TableCell><TableCell>Вихідні</TableCell><TableCell>Усього</TableCell><TableCell>Тривалість</TableCell><TableCell>Вартість</TableCell></TableRow></TableHead><TableBody>{history.data.items.map((item) => <TableRow key={item.id}><TableCell>{new Date(item.startedAt).toLocaleString('uk-UA')}</TableCell><TableCell>{operationLabels[item.operation] ?? item.operation}</TableCell><TableCell>{item.model}</TableCell><TableCell><Chip size="small" color={item.status === 'Succeeded' ? 'success' : 'default'} label={statusLabels[item.status]} /></TableCell><TableCell align="right">{item.inputTokens == null ? '—' : count(item.inputTokens)}</TableCell><TableCell align="right">{item.outputTokens == null ? '—' : count(item.outputTokens)}</TableCell><TableCell align="right">{item.totalTokens == null ? '—' : count(item.totalTokens)}</TableCell><TableCell align="right">{duration(item.durationMilliseconds)}</TableCell><TableCell>{money(item.estimatedCostUsd)}</TableCell></TableRow>)}</TableBody></Table></Box>}
    {history.data && history.data.totalPages > 1 && <Pagination page={history.data.page} count={history.data.totalPages} onChange={(_, page) => update({ page })} />}
    </DashboardSection>
  </Stack>;
}
