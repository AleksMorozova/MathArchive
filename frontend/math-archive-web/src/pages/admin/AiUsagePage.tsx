import { AiObservabilityPanel } from './AiObservabilityPanel';
import { AiLateEvidence } from './AiLateEvidence';
import { AiOperationPricing, priceLabels, readPricing } from './AiOperationPricing';
import { Alert, Box, Button, Chip, MenuItem, Pagination, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { getAiUsageHistory, getAiUsageSummary } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { ErrorState, LoadingState } from '../../components/StateView';
import { Dashboard, DashboardSection, DateControls, Distribution, Metrics, Timeline, TokenMix, analyticsGrid, count, duration, money, successRate } from './AiDashboard';
import { AiAccountingSummary } from './AiAccountingSummary';
import type { AiUsageBucket, AiUsageFilters, AiUsageItem } from '../../types/ai';
import { analyticsBoundaries, localDateValue, presetDates } from '../../utils/analyticsDates';

const statusLabels = { Succeeded: 'Успішно', Failed: 'Помилка', TimedOut: 'Час вичерпано', Cancelled: 'Скасовано', Prepared: 'Підготовлено', Dispatched: 'Надіслано до провайдера' } as const;
const costLabels = { Legacy: 'Історична оцінка без відомостей про тариф', LegacyCurrentEstimate: 'Оцінка за поточним стандартним тарифом',
  Calculated: 'Розраховано', Pending: 'Очікується', MissingUsage: 'Немає даних про токени', Unpriced: 'Немає тарифу' } as const;
const initialFilters: AiUsageFilters = { page: 1, pageSize: 20 };
const operationLabels: Record<string, string> = { MaterialAnalysis: 'Аналіз матеріалу', ImagePosterTransformation: 'Обробка зображення', IndexVision: 'OCR', IndexEmbedding: 'Індексація фрагментів' };
function costRows(rows: AiUsageBucket[]) {
  return rows.flatMap(row => row.estimatedCostUsd == null ? [] : [{ label: row.label, value: row.estimatedCostUsd }]);
}
function readLegacyEstimate(row: AiUsageItem) {
  return row.legacyEstimateJson ? JSON.parse(row.legacyEstimateJson) as {
    estimatedAt: string; result: { tariff: { version: string; input: number | null; output: number | null } };
  } : null;
}

export function usageCsv(items: AiUsageItem[]) {
  const cell = (value: string | number | null) => {
    const text = value == null ? '' : String(value);
    const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [
    ['Дата (UTC)', 'Операція', 'Модель', 'Статус', 'Вхідні токени', 'Вихідні токени', 'Усього токенів', 'Тривалість (мс)', 'Орієнтовна вартість (USD)', 'Резерв (USD)', 'Стан розрахунку', 'Невизначений результат', 'Модель у відповіді', 'Версія тарифу', 'Кешовані вхідні', 'Токени міркування', 'Вхідні текстові', 'Вхідні зображення', 'Вихідні текстові', 'Вихідні зображення', 'Розрахована економія (USD)', 'Перевищено резерв', 'Бюджетне рішення', 'Зміна резерву (USD)', 'Дата оцінки за поточним тарифом (UTC)', 'Вхідний тариф оцінки (USD за 1 млн)', 'Вихідний тариф оцінки (USD за 1 млн)'],
    ...items.map(row => {
      const snapshot = readPricing(row);
      const estimate = readLegacyEstimate(row);
      const details = snapshot?.observed.details;
      return [row.startedAt, row.operation, row.model, statusLabels[row.status], row.inputTokens,
        row.outputTokens, row.totalTokens, row.durationMilliseconds, row.estimatedCostUsd, row.reservedUsd ?? null,
        snapshot ? priceLabels[snapshot.result.status] : row.costStatus ? costLabels[row.costStatus] : null, row.unresolved ? 'Так' : null,
        row.returnedModel ?? null, snapshot?.result.tariff?.version ?? estimate?.result.tariff.version ?? null, details?.cachedInput ?? null,
        details?.reasoning ?? null, details?.textInput ?? null, details?.imageInput ?? null, details?.textOutput ?? null,
        details?.imageOutput ?? null, snapshot?.result.cacheSavingsUsd ?? null, snapshot ? (snapshot.result.exceededReservation ? 'Так' : 'Ні') : null,
        row.budgetResolutionAction ?? null, row.budgetAdjustmentUsd ?? null, estimate?.estimatedAt ?? null,
        estimate?.result.tariff.input ?? null, estimate?.result.tariff.output ?? null];
    }),
  ].map(row => row.map(cell).join(',')).join('\r\n');
}


export function AiUsagePage() {
  const [filters, setFilters] = useState(initialFilters);
  const [observing, setObserving] = useState(false);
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
    <Box><Button href="/admin/ai-usage/reconciliation">Звірка витрат AI</Button></Box>
    {summary.isLoading && <LoadingState />}
    {summary.isError && <ErrorState message={getApiErrorMessage(summary.error)} />}
    {data && <Metrics primary items={[
      ['Орієнтовна вартість за вибраний період', money(data.estimatedCostUsd), 'Оцінка за відомими тарифами'],
      ['Запитів за вибраний період', data.requestsForPeriod, 'Операції всіх функцій AI'],
      ['Частка успішних операцій', successRate(data.succeeded, data.requestsForPeriod), `${count(data.succeeded)} успішних · ${count(data.failed)} неуспішних`],
      ['Середня тривалість', duration(data.averageDurationMilliseconds), 'Час виконання операції'],
    ]} />}
    {data?.accounting && <AiAccountingSummary totals={data.accounting} />}
    {data?.monthlyWarningLimitUsd != null && <Alert severity={data.limitUsagePercent >= 80 ? 'warning' : 'info'}>
      Попередження за місячною розрахованою вартістю · {data.limitUsagePercent}% порога {money(data.monthlyWarningLimitUsd)}.
      {data.legacyPrecheckEnabled
        ? ' Для аналізу матеріалів і постерів діє неатомарна попередня перевірка.'
        : ' Неатомарна попередня перевірка вимкнена.'}
      {' Жорсткі обмеження задаються в бюджетах AI.'}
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
    <DashboardSection title="Витрати, виконання та аномалії">
      <Button onClick={() => setObserving(value => !value)} aria-expanded={observing}>
        {observing ? 'Згорнути аналіз' : 'Показати аналіз AI'}
      </Button>
      {observing && <AiObservabilityPanel filters={summaryFilters} />}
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
    {history.data && <Box sx={{ overflowX: 'auto' }}><Table size="small" aria-label="Історія операцій AI" sx={{ minWidth: 740, '& :is(th,td)': { fontVariantNumeric: 'tabular-nums' } }}><TableHead><TableRow><TableCell>Дата і час</TableCell><TableCell>Операція</TableCell><TableCell>Модель</TableCell><TableCell>Статус</TableCell><TableCell>Вхідні</TableCell><TableCell>Вихідні</TableCell><TableCell>Усього</TableCell><TableCell>Тривалість</TableCell><TableCell>Вартість</TableCell></TableRow></TableHead><TableBody>{history.data.items.map((item) => <TableRow key={item.id}><TableCell>{new Date(item.startedAt).toLocaleString('uk-UA')}</TableCell><TableCell>{operationLabels[item.operation] ?? item.operation}</TableCell><TableCell>{item.model}</TableCell><TableCell><Chip size="small" color={item.status === 'Succeeded' ? 'success' : 'default'} label={statusLabels[item.status]} /></TableCell><TableCell align="right">{item.inputTokens == null ? '—' : count(item.inputTokens)}</TableCell><TableCell align="right">{item.outputTokens == null ? '—' : count(item.outputTokens)}</TableCell><TableCell align="right">{item.totalTokens == null ? '—' : count(item.totalTokens)}</TableCell><TableCell align="right">{duration(item.durationMilliseconds)}</TableCell><TableCell>
      {money(item.estimatedCostUsd)}
      {item.pricingResultJson ? <AiOperationPricing row={item} /> : item.costStatus && <Typography variant="caption" display="block">{costLabels[item.costStatus]}</Typography>}
      {item.legacyEstimateJson && <Typography variant="caption" display="block">
        Дата оцінки (UTC) {readLegacyEstimate(item)?.estimatedAt} · Версія {readLegacyEstimate(item)?.result.tariff.version}
      </Typography>}
      <AiLateEvidence json={item.lateEvidenceJson} amendments={item.lateEvidenceAmendmentJson}
        conflicts={item.lateEvidenceConflictJson} pending={item.pendingCompletionJson}
        retryAt={item.pendingCompletionRetryAt} adjustment={item.lateAdjustmentJson} />
      {item.budgetResolutionAction && <Typography variant="caption" display="block">
        Резерв опрацьовано · зміна {money(item.budgetAdjustmentUsd ?? null)}
      </Typography>}
      {item.reservedUsd != null && item.estimatedCostUsd == null &&
        (!item.budgetResolutionAction || (item.budgetResolutionAction === 'AcceptUncertainty' && !item.lateAdjustmentJson)) && <Typography variant="caption" display="block">Резерв: {money(item.reservedUsd)}</Typography>}
      {item.unresolved && <Typography variant="caption" display="block">Невизначений результат</Typography>}
    </TableCell></TableRow>)}</TableBody></Table></Box>}
    {history.data && history.data.totalPages > 1 && <Pagination page={history.data.page} count={history.data.totalPages} onChange={(_, page) => update({ page })} />}
    </DashboardSection>
  </Dashboard>;
}
