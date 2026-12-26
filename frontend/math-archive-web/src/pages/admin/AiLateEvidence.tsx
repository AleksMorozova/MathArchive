import { Alert, Typography } from '@mui/material';
import { money } from './AiDashboard';

type Observation = {
  input: number | null; output: number | null; returnedModel: string | null; providerRequestId: string | null;
};
type Evidence = {
    completedAt: string; outcome: string; calculatedCost: number | null; retained: number;
    conflict: boolean | null; observed: Observation;
};

export function canApplyLateEvidence(json?: string | null, amendments?: string | null) {
  const effective: Evidence | undefined = amendments ? (JSON.parse(amendments) as Evidence[]).at(-1) :
    json ? JSON.parse(json) as Evidence : undefined;
  return effective?.calculatedCost != null && effective.observed.input != null && effective.observed.output != null;
}

export function AiLateEvidence({ json, amendments, conflicts, pending, retryAt, adjustment }: {
  json?: string | null; amendments?: string | null; conflicts?: string | null; pending?: string | null; adjustment?: string | null;
  retryAt?: string | null;
}) {
  if (!json && !pending && !adjustment) return null;
  const data = json ? JSON.parse(json) as Evidence : null;
  const later = amendments ? JSON.parse(amendments) as Evidence[] : [];
  const competing = conflicts ? JSON.parse(conflicts) as Evidence[] : [];
  const queued = pending ? JSON.parse(pending) as { usage: Observation; calculatedCost: number | null; completedAt: string } : null;
  const audit = adjustment ? JSON.parse(adjustment) as { at: string; admin: string; evidence: string; reason: string; adjustmentUsd: number } : null;
  const detail = (observed: Observation, cost: number | null) => <>
    вхідні / вихідні {observed.input ?? '—'} / {observed.output ?? '—'} · {money(cost)} ·
    {' '}{observed.returnedModel ?? '—'} · {observed.providerRequestId ?? '—'}
  </>;
  return <Alert severity={(data?.conflict && !audit) || competing.length || queued ? 'warning' : 'info'}>
    {queued && <Typography variant="body2">
      {retryAt ? 'Дані збережено для повторного запису з ' + retryAt : 'Повторний запис призупинено. Дані збережено.'}
      {' · '}{queued.completedAt} · {detail(queued.usage, queued.calculatedCost)}
    </Typography>}
    {data && <>
      <Typography variant="body2">{data.conflict ? 'Пізні дані суперечать бюджетному рішенню' : 'Початкові пізні дані провайдера'}</Typography>
      <Typography variant="caption" display="block">{data.completedAt} · {data.outcome} · {detail(data.observed, data.calculatedCost)}</Typography>
      <Typography variant="caption" display="block">За рішенням утримано {money(data.retained)}</Typography>
    </>}
    {later.map((item, index) => <Typography key={index} variant="caption" display="block">
      Доповнені дані · {item.completedAt} · {detail(item.observed, item.calculatedCost)}
    </Typography>)}
    {competing.map((item, index) => <Typography key={index} variant="caption" display="block">
      Суперечливі дані для перевірки · {item.completedAt} · {detail(item.observed, item.calculatedCost)}
    </Typography>)}
    {audit && <Typography variant="caption" display="block">Окреме коригування {money(audit.adjustmentUsd)} · {audit.at} · {audit.admin} · {audit.reason} · {audit.evidence}</Typography>}
  </Alert>;
}
