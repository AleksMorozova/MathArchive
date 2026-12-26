import { Alert, Box, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { getAiObservation } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { LoadingState } from '../../components/StateView';
import type { AiUsageFilters } from '../../types/ai';
import type { OperationalAnalysis, OperationAnalysis, Timing } from '../../types/aiObservation';
import { DashboardSection, Metrics, count, duration, money } from './AiDashboard';

const warningLabels: Record<string, string> = {
  Failures: 'Висока частка помилок або тайм-аутів', Repeats: 'Часте повторне виконання',
  Overruns: 'Регулярне перевищення резервів', SpendingIncrease: 'Зростання оцінки витрат відносно попереднього періоду',
  UnresolvedIncrease: 'Зростає кількість нерозв’язаних спроб', LockLatency: 'Тривале очікування блокування бюджету',
  Unpriced: 'Є завершені операції без розрахунку вартості', MissingUsage: 'Є завершені операції без повних даних про токени',
  ConflictingEvidence: 'Пізні дані провайдера суперечать бюджетному рішенню'
};
const stages: Record<string, string> = {
  assistant: 'Запит помічника', agent: 'Виконання агента', provider: 'Виклик провайдера', retrieval: 'Пошук RAG', indexing: 'Індексація',
  pricing: 'Добір тарифу', calculation: 'Розрахунок вартості', admission: 'Допуск за бюджетом',
  settlement: 'Закриття резерву', budget_lock: 'Очікування блокування', budget_projection: 'Запит зобов’язань',
  usage_dashboard: 'Звіт використання', assistant_dashboard: 'Звіт помічника', request_economics: 'Витрати запитів',
  request_detail: 'Деталі запиту'
};
const operations: Record<string, string> = {
  RouterAgent: 'Маршрутизація', TutorAgent: 'Пояснення', ExerciseAgent: 'Вправи', VerifierAgent: 'Перевірка',
  Embedding: 'Векторизація запиту', IndexEmbedding: 'Векторизація матеріалів', IndexVision: 'OCR',
  MaterialAnalysis: 'Аналіз матеріалів', ImagePosterTransformation: 'Постери'
};
const nullable = (v: number | null) => v == null ? '—' : count(v);
const percent = (v: number | null) => v == null ? '—' : `${(v * 100).toLocaleString('uk-UA', { maximumFractionDigits: 1 })}%`;
export function LatencyText({ values }: { values: Timing }) {
  return <Typography component="span" variant="caption">
    P50 {duration(values.p50Ms)} · P95 {duration(values.p95Ms)} · P99 {duration(values.p99Ms)} · n={values.latencySamples}
  </Typography>;
}

function IndexReuseSummary({ data }: { data: NonNullable<OperationalAnalysis['indexReuse']> }) {
  return <Typography>Індексація: {data.indexRuns} запусків · повторно використано векторів {nullable(data.reusedEmbeddings)} і текстів {nullable(data.reusedExtraction)} · нові виклики embeddings {data.newEmbeddingAttempts} · OCR {data.ocrAttempts} · {money(data.cost)} · повтори {money(data.retryCost)}.</Typography>;
}

export function RagObservationSummary() {
  const query = useQuery({ queryKey: ['ai-usage', 'observability', {}], queryFn: ({ signal }) => getAiObservation({}, signal) });
  if (query.isLoading) return <LoadingState />;
  if (query.isError) return <Alert severity="error">{getApiErrorMessage(query.error)}</Alert>;
  return query.data?.indexReuse ? <IndexReuseSummary data={query.data.indexReuse} /> : null;
}

function OperationRows({ rows }: { rows: OperationAnalysis[] }) {
  return <Box sx={{ overflowX: 'auto' }}><Table size="small">
    <TableHead><TableRow>{['Операція', 'Дані про виконання', 'Розрахунок', 'Резерв і відхилення', 'Затримка провайдера'].map(x => <TableCell key={x}>{x}</TableCell>)}</TableRow></TableHead>
    <TableBody>{rows.slice().sort((a,b) => (b.cost ?? -1) - (a.cost ?? -1)).map(r => <TableRow key={`${r.operation}-${r.model}`}>
      <TableCell>{operations[r.operation ?? ''] ?? r.operation}{r.model && <Typography display="block" variant="caption">{r.model}</Typography>}</TableCell>
      <TableCell>{count(r.dispatched)} з {count(r.attempts)} надіслано · успіх {percent(r.dispatched ? r.succeeded / r.dispatched : null)}
        <Typography display="block" variant="caption">Помилки {r.failed} · скасовано {r.cancelled} · тайм-аути {r.timedOut} · повтори {r.repeats}</Typography>
        <Typography display="block" variant="caption">Вхідні / вихідні {nullable(r.input)} / {nullable(r.output)}</Typography>
      </TableCell>
      <TableCell>{money(r.cost)} · {money(r.averagePricedDispatchUsd)} / спробу з ціною
        <Typography display="block" variant="caption">Покриття {percent(r.dispatchCoverage)} · без ціни {r.unpriced} · без токенів {r.missingUsage}</Typography>
        <Typography display="block" variant="caption">Повтори {money(r.repeatedCost)} · неуспішні {money(r.failedCost)} · скасовані {money(r.cancelledCost)}</Typography>
      </TableCell>
      <TableCell>{money(r.reserved)} / {money(r.settled)} · n={r.comparableReservations}
        <Typography display="block" variant="caption">Звільнено {money(r.released)} · понад резерв {money(r.overrunAmount)} ({r.overruns})</Typography>
        <Typography display="block" variant="caption">Середній резерв / вартість {r.reservationRatio == null ? '—' : r.reservationRatio.toFixed(2)}</Typography>
        <Typography display="block" variant="caption">Резерв − ціна: P50 {money(r.errorP50Usd)} · P95 {money(r.errorP95Usd)}</Typography>
      </TableCell>
      <TableCell><LatencyText values={r} /></TableCell>
    </TableRow>)}</TableBody>
  </Table></Box>;
}

export function AiObservabilityPanel({ filters }: { filters: Omit<AiUsageFilters, 'page' | 'pageSize'> }) {
  const query = useQuery({ queryKey: ['ai-usage', 'observability', filters], queryFn: ({ signal }) => getAiObservation(filters, signal) });
  if (query.isLoading) return <LoadingState />;
  if (query.isError) return <Alert severity="error">{getApiErrorMessage(query.error)}</Alert>;
  if (!query.data) return null;
  const { totals, warnings, runtimeLatency, indexReuse } = query.data;
  return <Stack spacing={2}>
    <Typography variant="caption">UTC: {query.data.from} – {query.data.to} · до 92 днів · відсотки на малих вибірках нестійкі.</Typography>
    <Metrics items={[
      ['Розрахована сума', money(totals.cost), `Покриття надісланих спроб: ${percent(totals.dispatchCoverage)}`],
      ['Середня ціна надісланої спроби з ціною', money(totals.averagePricedDispatchUsd), `n=${totals.pricedDispatched}`],
      ['Невизначені спроби', totals.unresolved],
      ['Пізні дані / суперечності', `${totals.lateEvidence} / ${totals.conflictingEvidence}`],
    ]} />
    {!!warnings.length && <Alert severity="warning"><ul>{warnings.map(w => <li key={w}>{warningLabels[w]}</li>)}</ul></Alert>}
    <DashboardSection title="Ціна й затримка за операцією"><OperationRows rows={query.data.operations} /></DashboardSection>
    {!!query.data.models.length && <Box component="details"><Typography component="summary">Розподіл за моделями</Typography><OperationRows rows={query.data.models} /></Box>}
    <DashboardSection title="Кеш та індексація">
      <Typography>Кешовані вхідні: {nullable(totals.cachedInput)} з {nullable(totals.inputWithCacheDetails)} повідомлених вхідних · {percent(totals.reportedCachedRatio)}.</Typography>
      <Typography>Виклики з кешем: {totals.cacheHits} з {totals.cacheSamples} із даними. Частка токенів, придатних для кешування: —.</Typography>
      <Typography>Оцінка з кешем {money(totals.cachedOperationCost)} · за стандартним тарифом {money(totals.cacheCounterfactualUsd)} · розрахована економія {money(totals.cacheSavings)}.</Typography>
      {indexReuse && <IndexReuseSummary data={indexReuse} />}
    </DashboardSection>
    <Box component="details">
      <Typography component="summary">Локальна продуктивність сервера</Typography>
      <Typography variant="body2">Наближені перцентилі показують верхні межі інтервалів від запуску цього процесу. Фільтри історії тут не застосовуються.</Typography>
      {query.data.runtimeSampledAt && <Typography variant="body2">Знімок сервера (UTC) {query.data.runtimeSampledAt}</Typography>}
      <Typography variant="body2">Знімок бюджетних показників (UTC) {query.data.budgetGaugeSampledAt ?? 'ще не зібрано'}
        {query.data.budgetGaugeStale && query.data.budgetGaugeSampledAt ? ' · Дані застаріли' : ''}</Typography>
      <Typography variant="caption">Для P50 потрібно 5 спостережень, для P95 — 20, для P99 — 100.</Typography>
      {runtimeLatency.map(row => <Typography key={row.stage} variant="body2">
        {stages[row.stage] ?? row.stage} · <LatencyText values={{ ...row, latencySamples: row.count }} />
        {row.lastObservedAt && ' · Останнє спостереження (UTC) ' + row.lastObservedAt}
      </Typography>)}
    </Box>
  </Stack>;
}
