import { Alert, Box, Button, Chip, MenuItem, Pagination, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { getAiUsageHistory, getAiUsageSummary } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { ErrorState, LoadingState } from '../../components/StateView';
import { Dashboard, DashboardSection, DateControls, Distribution, Metrics, Timeline, TokenMix, analyticsGrid, count, duration, money, successRate } from './AiDashboard';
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
  return <Dashboard title="Використання AI" description="Операції AI у MathArchive · орієнтовна вартість, моделі та використання токенів">
    {summary.isLoading && <LoadingState />}
    {summary.isError && <ErrorState message={getApiErrorMessage(summary.error)} />}
    {data && <Metrics primary items={[
      ['Орієнтовна вартість за вибраний період', money(data.estimatedCostUsd), 'Оцінка за відомими тарифами'],
      ['Запитів за вибраний період', data.requestsForPeriod, 'Операції всіх функцій AI'],
      ['Частка успішних операцій', successRate(data.succeeded, data.requestsForPeriod), `${count(data.succeeded)} успішних · ${count(data.failed)} неуспішних`],
      ['Середня тривалість', duration(data.averageDurationMilliseconds), 'Час виконання операції'],
    ]} />}
    {data && data.limitUsagePercent >= 80 && <Alert severity={data.limitReached ? 'error' : 'warning'}>
      {data.limitReached ? 'Місячний ліміт використання AI вичерпано.' : 'Використано понад 80% місячного ліміту AI.'}
    </Alert>}
    <DashboardSection title="Період і фільтри">
      <Box sx={analyticsGrid}>
        <DateControls from={filters.from ? localDateValue(new Date(filters.from)) : ''}
          to={filters.to ? localDateValue(new Date(new Date(filters.to).getTime() - 1)) : ''}
          onPreset={days => setPreset(days)}
          onDate={(field, value) => update({ [field]: value ? analyticsBoundaries(value, value)?.[field] : undefined })}>
          <Button size="small" onClick={() => setPreset(undefined, true)}>Поточний місяць</Button>
        </DateControls>
        <Stack gap={1}>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,140px),1fr))', gap: 1 }}>
            <TextField size="small" select label="Статус" value={filters.status ?? ''} onChange={e => update({ status: e.target.value || undefined })}><MenuItem value="">Усі</MenuItem>{Object.entries(statusLabels).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>
            <TextField size="small" label="Модель" value={filters.model ?? ''} onChange={e => update({ model: e.target.value || undefined })} />
            <TextField size="small" select label="Операція" value={filters.operation ?? ''} onChange={e => update({ operation: e.target.value || undefined })}><MenuItem value="">Усі</MenuItem>{Object.entries(operationLabels).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>
          </Box>
          <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
            <Button size="small" onClick={() => setFilters(initialFilters)}>Скинути фільтри</Button>
            {Object.values(summaryFilters).some(Boolean) && <Chip size="small" label="Фільтри застосовано" />}
          </Stack>
        </Stack>
      </Box>
    </DashboardSection>
    {data && data.requestsForPeriod === 0 && <Alert severity="info">За вибраними фільтрами операцій AI немає.</Alert>}
    {data && data.requestsForPeriod > 0 && <>
      {breakdown && <Box sx={analyticsGrid}>
        <Timeline title="Орієнтовна вартість за днями (UTC)" rows={costRows(breakdown.daysUtc)} format={money} line />
        <Timeline title="Операції за днями (UTC)" rows={breakdown.daysUtc.map(row => ({ label: row.label, value: row.requests }))} />
        <Distribution title="Орієнтовна вартість за моделями" rows={costRows(breakdown.models)} />
        <Distribution title="Орієнтовна вартість за операціями" rows={costRows(breakdown.operations).map(row => ({ ...row, label: operationLabels[row.label] ?? row.label }))} />
      </Box>}
      <TokenMix input={data.inputTokens} output={data.outputTokens} />
    </>}
    <DashboardSection title="Історія операцій">
    <Button sx={{ alignSelf: 'start' }} onClick={exportHistory} disabled={exporting || !history.data?.totalCount}>{exporting ? 'Експортуємо…' : 'Експортувати CSV'}</Button>
    {exportError && <Alert severity="error">{exportError}</Alert>}
    {history.data?.totalCount === 0 && <Typography>За цими фільтрами операцій немає.</Typography>}
    {history.isLoading && <LoadingState />}
    {history.isError && <ErrorState message={getApiErrorMessage(history.error)} />}
    {history.data && <Box sx={{ overflowX: 'auto' }}><Table size="small" aria-label="Історія операцій AI" sx={{ minWidth: 740, '& :is(th,td)': { fontVariantNumeric: 'tabular-nums' } }}><TableHead><TableRow><TableCell>Дата і час</TableCell><TableCell>Операція</TableCell><TableCell>Модель</TableCell><TableCell>Статус</TableCell><TableCell>Вхідні</TableCell><TableCell>Вихідні</TableCell><TableCell>Усього</TableCell><TableCell>Тривалість</TableCell><TableCell>Вартість</TableCell></TableRow></TableHead><TableBody>{history.data.items.map((item) => <TableRow key={item.id}><TableCell>{new Date(item.startedAt).toLocaleString('uk-UA')}</TableCell><TableCell>{operationLabels[item.operation] ?? item.operation}</TableCell><TableCell>{item.model}</TableCell><TableCell><Chip size="small" color={item.status === 'Succeeded' ? 'success' : 'default'} label={statusLabels[item.status]} /></TableCell><TableCell align="right">{item.inputTokens == null ? '—' : count(item.inputTokens)}</TableCell><TableCell align="right">{item.outputTokens == null ? '—' : count(item.outputTokens)}</TableCell><TableCell align="right">{item.totalTokens == null ? '—' : count(item.totalTokens)}</TableCell><TableCell align="right">{duration(item.durationMilliseconds)}</TableCell><TableCell>{money(item.estimatedCostUsd)}</TableCell></TableRow>)}</TableBody></Table></Box>}
    {history.data && history.data.totalPages > 1 && <Pagination page={history.data.page} count={history.data.totalPages} onChange={(_, page) => update({ page })} />}
    </DashboardSection>
  </Dashboard>;
}
