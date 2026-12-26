import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { downloadReconciliation, getReconciliationDetail, reviewReconciliation } from '../../api/aiReconciliationApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import type { ComparisonStatus, ReconciliationDetail, ReconciliationResult, ReviewState } from '../../types/aiReconciliation';
import { currency } from './AiBillingImport';
import { Metrics } from './AiDashboard';

export const comparisonLabels: Record<ComparisonStatus, string> = {
  AwaitingProviderData: 'Очікуємо дані постачальника', Matched: 'Суми збігаються', WithinTolerance: 'У межах допуску',
  DiscrepancyDetected: 'Виявлено розбіжність', IncompleteCoverage: 'Неповне покриття', NotComparable: 'Дані непорівнювані',
};
const reviewLabels: Record<ReviewState, string> = { Unreviewed: 'Відкрито', Reviewed: 'Розглянуто', Resolved: 'Закрито' };
const causes: Record<string, string> = {
  Unexplained: 'Причину не встановлено', MissingUsage: 'Відсутні дані використання', UnresolvedAttempt: 'Невизначена операція',
  UnsupportedPricing: 'Непідтримуваний вимір тарифікації', MissingTariff: 'Відсутній історичний тариф',
  TariffChange: 'Зміна тарифу', ModelAlias: 'Різні ідентифікатори моделі', CacheBilling: 'Тарифікація кешу',
  ProviderAdjustment: 'Знижка або коригування постачальника', PeriodMismatch: 'Різні звітні періоди',
  ExternalActivity: 'Активність поза MathArchive', ReportingDelay: 'Затримка звітності',
  Overlap: 'Перетин зовнішніх звітів', BudgetAdjustment: 'Адміністративне коригування бюджету',
};
const signals: Record<string, string> = {
  UnattributedScope: 'Сферу проєкту та період не підтверджено для MathArchive.',
  MissingProviderData: 'Немає імпортованих даних за вибрану сферу.',
  PartialPeriod: 'Частина днів не має повного звіту.',
  OpenUtcDay: 'Період містить незакритий день UTC.',
  CurrencyMismatch: 'Доступні суми в іншій валюті.',
  MissingDimension: 'Постачальник не надав потрібний вимір для всіх позицій.',
  MissingSelectedGroup: 'Немає зовнішніх позицій для вказаної моделі чи операції.',
  SignedProviderLine: 'У звіті є від’ємна позиція. Перевірте її джерело.',
  MissingLocalUsage: 'У журналі бракує даних використання.',
  UnresolvedLocalUsage: 'У журналі є операції з невизначеною вартістю.',
  LegacyAttribution: 'Є історичні записи без підтвердженого постачальника.',
  MissingTariff: 'Для частини операцій немає знімка історичного тарифу.',
  UnpricedWithUsage: 'Є нерозраховані операції з відомим обсягом. Перевірте виміри тарифікації.',
  BudgetAdjustment: 'Є окремі адміністративні коригування бюджету.',
  UnknownCost: 'Не всі суми можна розрахувати за журналом.',
  NoLocalOperations: 'Для зовнішнього споживання немає відповідних локальних операцій.',
};

function amount(value: number | null | undefined) {
  return value == null ? '—' : currency(value, 'USD');
}

export function ReconciliationMetrics({ result }: { result: ReconciliationResult }) {
  const percent = result.coveragePercent;
  return <Stack gap={1.5}>
    <Box><Chip label={comparisonLabels[result.status]} color={result.status === 'DiscrepancyDetected' ? 'warning' : 'default'} /></Box>
    <Metrics items={[
      ['Розраховано MathArchive', amount(result.local?.knownUsd), result.local ? `Операцій: ${result.local.operations} · невідомих сум: ${result.local.unknown}` : 'Потрібне підтвердження проєкту'],
      ['За звітом постачальника', result.external.map(x => currency(x.amount, x.currency)).join(' / ') || 'Немає даних', `Закрито днів: ${result.coveredDays} з ${result.requestedDays}`],
      ['Постачальник мінус MathArchive', amount(result.signedDifferenceUsd),
        result.absoluteDifferenceUsd == null ? undefined : `Абсолютна різниця: ${amount(result.absoluteDifferenceUsd)}${result.relativeDifferencePercent == null ? '' : ` · ${result.relativeDifferencePercent.toLocaleString('uk-UA')} %`}`],
      ['Покриття тарифами', percent == null ? '—' : percent.toLocaleString('uk-UA') + ' %'],
      ['Резерв активних надсилань', amount(result.local?.activeReservationUsd)],
      ['Резерв невизначених операцій', amount(result.local?.unresolvedReservationUsd), result.local ? `Операцій: ${result.local.unresolved}` : undefined],
      ['Коригування бюджету', amount(result.local?.administrativeDeltaUsd)],
    ]} />
    <Typography variant="caption" color="text.secondary">Допуски: {amount(result.absoluteToleranceUsd)} і {result.relativeTolerancePercent.toLocaleString('uk-UA')} %.</Typography>
    {result.signals.length > 0 && <Alert severity={result.status === 'IncompleteCoverage' ? 'warning' : 'info'}>
      <Box component="ul" sx={{ my: 0, pl: 2 }}>{result.signals.map(code => <li key={code}>{signals[code] ?? 'Потрібна перевірка даних.'}</li>)}</Box>
    </Alert>}
  </Stack>;
}

function ReviewForm({ detail }: { detail: ReconciliationDetail }) {
  const { run, reviews } = detail;
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [cause, setCause] = useState('Unexplained');
  const [confirmed, setConfirmed] = useState(false);
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (state: ReviewState) => reviewReconciliation(run.id, {
      previousReviewId: reviews[0]?.id ?? null, state, cause, confirmed, reason: reason.trim(), evidence: evidence.trim() || null,
    }),
    onSuccess: async () => {
      setReason('');
      setEvidence('');
      setCause('Unexplained');
      setConfirmed(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-reconciliation', 'detail', run.id] }),
        queryClient.invalidateQueries({ queryKey: ['ai-reconciliation', 'runs'] }),
      ]);
    },
  });
  const unavailable = save.isPending || !reason.trim() || (confirmed && (!evidence.trim() || cause === 'Unexplained'));
  if (run.result.status === 'Matched' || run.result.status === 'WithinTolerance') return null;
  return <Stack gap={1.25} component="section" aria-label="Розгляд розбіжності">
    <Typography variant="h6">Розгляд · {reviewLabels[run.reviewState]}</Typography>
    <TextField size="small" multiline label="Пояснення" value={reason} onChange={e => setReason(e.target.value)} inputProps={{ maxLength: 1000 }} />
    <TextField size="small" select label="Причина" value={cause} onChange={e => setCause(e.target.value)}>
      {Object.entries(causes).map(([code, label]) => <MenuItem key={code} value={code}>{label}</MenuItem>)}
    </TextField>
    <TextField size="small" label="Посилання на доказ" value={evidence} onChange={e => setEvidence(e.target.value)} inputProps={{ maxLength: 250 }} />
    <FormControlLabel label="Причину підтверджено доказом" control={<Switch checked={confirmed} onChange={(_, value) => setConfirmed(value)} />} />
    {save.isError && <Alert severity="error">{getApiErrorMessage(save.error)}</Alert>}
    <Stack direction="row" gap={1} flexWrap="wrap">
      {run.reviewState === 'Unreviewed' && <Button disabled={unavailable} onClick={() => save.mutate('Reviewed')}>Позначити розглянутою</Button>}
      {run.reviewState === 'Reviewed' && <Button disabled={unavailable} onClick={() => save.mutate('Resolved')}>Закрити розгляд</Button>}
      {run.reviewState !== 'Unreviewed' && <Button disabled={unavailable} onClick={() => save.mutate('Unreviewed')}>Відкрити повторно</Button>}
    </Stack>
    {reviews.length > 0 && <Stack gap={1} component="section" aria-label="Історія розгляду">
      <Typography variant="subtitle2">Історія розгляду</Typography>
      {reviews.map(review => <Box key={review.id} sx={{ overflowWrap: 'anywhere' }}>
        <Typography variant="body2">{review.actor} · {review.createdAt} · {reviewLabels[review.previous]} → {reviewLabels[review.state]}</Typography>
        <Typography variant="body2">{causes[review.cause]} · {review.confirmed ? 'Підтверджено' : 'Припущення'} · {review.reason}</Typography>
        {review.evidence && <Typography variant="caption">{review.evidence}</Typography>}
      </Box>)}
    </Stack>}
  </Stack>;
}

export function AiReconciliationDetail({ id, close, openReport }: { id: string; close: () => void; openReport: (id: string) => void }) {
  const detail = useQuery({
    queryKey: ['ai-reconciliation', 'detail', id],
    queryFn: ({ signal }) => getReconciliationDetail(id, signal),
  });
  const download = useMutation({ mutationFn: () => downloadReconciliation(id) });
  const data = detail.data;
  return <Dialog open onClose={close} fullWidth maxWidth="md">
    <DialogTitle>Деталі звірки</DialogTitle>
    <DialogContent dividers>
      <Stack gap={2}>
        {detail.isLoading && <Typography>Завантажуємо…</Typography>}
        {detail.isError && <Alert severity="error">{getApiErrorMessage(detail.error)}</Alert>}
        {data && <>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {data.run.query.from} → {data.run.query.toExclusive} UTC · {data.run.actor}
            {' · '}{data.run.query.organization} / {data.run.query.project ?? 'без проєкту'}
            {data.run.query.model && ' · ' + data.run.query.model}
            {data.run.query.operation && ' · ' + data.run.query.operation}
          </Typography>
          <ReconciliationMetrics result={data.run.result} />
          {data.run.result.reportIds.length > 0 && <Stack direction="row" gap={1} flexWrap="wrap">
            {data.run.result.reportIds.map((reportId, index) => <Button key={reportId} onClick={() => openReport(reportId)}>Звіт {index + 1}</Button>)}
          </Stack>}
          <ReviewForm detail={data} />
        </>}
        {download.isError && <Alert severity="error">{getApiErrorMessage(download.error)}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={!data || download.isPending} onClick={() => download.mutate()}>Експортувати CSV</Button>
      <Button onClick={close}>Закрити</Button>
    </DialogActions>
  </Dialog>;
}

