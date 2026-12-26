import { Box, Stack, Typography } from '@mui/material';
import type { AssistantRequestDetail } from '../../types/assistant';
import type { RequestEconomics } from '../../types/aiObservation';
import { AiLateEvidence } from './AiLateEvidence';
import { AiOperationPricing } from './AiOperationPricing';
import { LatencyText } from './AiObservabilityPanel';
import { DashboardSection, Metrics, duration, money } from './AiDashboard';

export function RequestCostMetrics({ data }: { data: RequestEconomics }) {
  return <DashboardSection title="Витрати навчальних запитів">
    <Metrics items={[
      ['Завершений запит', money(data.averageCompletedUsd), `n=${data.completed} з викликами`],
      ['Середня ціна надісланої відповіді', money(data.averageDeliveredUsd), `Сервер завершив ${data.delivered} відповідей`],
      ['Уся робота на одну надіслану відповідь', money(data.workloadPerDeliveredUsd)],
      ['Помилки / перервані', `${money(data.failedCost)} / ${money(data.abandonedCost)}`],
    ]} />
    <Typography variant="body2">Відомі суми · покриття {data.pricedAttempts} / {data.dispatchedAttempts} · невідоме надсилання {data.deliveryUnknown}.</Typography>
    <Typography variant="body2">Без надсилання {money(data.notSentCost)} · регенерація {money(data.regenerationCost)} · перевірка {money(data.verificationCost)}.</Typography>
    <LatencyText values={data} />
  </DashboardSection>;
}

export function ExecutionTimeline({ request }: { request: AssistantRequestDetail }) {
  let executions: { AttemptId?: string; IsParallel?: boolean }[] = [];
  try { executions = JSON.parse(request.executionsJson); } catch { /* Older history may omit executions */ }
  const attempts = [...(request.pricingAttempts ?? [])].sort((a,b) =>
    Date.parse(a.dispatchedAt ?? a.startedAt) - Date.parse(b.dispatchedAt ?? b.startedAt) || (a.attemptNumber ?? 0) - (b.attemptNumber ?? 0));
  const start = Date.parse(request.createdAt);
  const wall = Math.max(1, request.durationMs, ...attempts.map(a => Date.parse(a.dispatchedAt ?? a.startedAt) - start + (a.providerDurationMs ?? 0)));
  const delivery = request.deliveryOutcome === 'ResponseCompleted' ? 'HTTP-відповідь завершено' :
    request.deliveryOutcome === 'NotSent' ? 'Не надіслано' : 'Невідомо';
  return <Stack gap={1}>
    <Typography variant="h6">Часова шкала виконання</Typography>
    <Typography variant="body2">Надсилання: {delivery} · тривалість запиту {duration(request.durationMs)} · відома вартість {money(request.costUsd)}</Typography>
    {attempts.map(a => {
      const parallel = executions.find(e => e.AttemptId === a.id)?.IsParallel;
      const offset = Math.max(0, Date.parse(a.dispatchedAt ?? a.startedAt) - start);
      return <Stack key={a.id} gap={0.5}>
        <Typography variant="body2">{a.operation} · +{offset} мс · {duration(a.providerDurationMs ?? null)}
          {parallel ? ' · паралельна гілка' : ''}{a.repeatReason === 'VerificationRegeneration' ? ' · регенерація після перевірки' : ''}
        </Typography>
        <Box sx={{ height: 6, position: 'relative', bgcolor: 'action.hover', borderRadius: 1 }}>
          <Box sx={{ bgcolor: parallel ? 'secondary.main' : 'primary.main', height: 6, position: 'absolute',
            left: `${100 * offset / wall}%`, width: `${100 * (a.providerDurationMs ?? 0) / wall}%` }} />
        </Box>
        <Typography variant="caption">{a.provider ?? '—'} · {a.model} · резерв {money(a.reservedUsd ?? null)} · {money(a.estimatedCostUsd)}
          {a.unresolved ? ' · невизначена вартість' : ''}{a.budgetResolutionAction ? ' · резерв опрацьовано' : ''}</Typography>
        <AiOperationPricing row={a} /><AiLateEvidence json={a.lateEvidenceJson} amendments={a.lateEvidenceAmendmentJson}
          conflicts={a.lateEvidenceConflictJson} pending={a.pendingCompletionJson}
          retryAt={a.pendingCompletionRetryAt} adjustment={a.lateAdjustmentJson} />
      </Stack>;
    })}
  </Stack>;
}
