import { AiLateEvidence, canApplyLateEvidence } from './AiLateEvidence';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  LinearProgress, MenuItem, Stack, Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { acceptLateAiEvidence, getAiBudgetAttempts, getAiBudgets, resolveAiBudgetAttempt } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { LoadingState } from '../../components/StateView';
import type { BudgetAction, BudgetAttempt, BudgetMode, BudgetPolicy, BudgetResolution, BudgetScope, BudgetSettings } from '../../types/aiBudget';
import { money } from './AiDashboard';

const scopeNames: Record<BudgetScope, string> = {
  Global: 'Усі операції', Assistant: 'Помічник для учнів', Indexing: 'Індексація та OCR',
  MaterialAnalysis: 'Аналіз матеріалів', Poster: 'Постери'
};
const modes: Record<BudgetMode, string> = { Disabled: 'Вимкнено', Soft: 'Попередження', Hard: 'Блокування' };
const actions: Record<BudgetAction, string> = {
  CancelUndispatched: 'Скасувати ненадіслану спробу', VerifiedNoCharge: 'Підтверджено відсутність оплати',
  VerifiedUsage: 'Підтверджено використання', AcceptUncertainty: 'Залишити невизначений резерв'
};
const statuses: Record<string, string> = {
  Prepared: 'Підготовлено', Dispatched: 'Можливо надіслано', Succeeded: 'Успішно',
  Failed: 'Помилка', Cancelled: 'Скасовано', TimedOut: 'Час вичерпано'
};
const initial: BudgetSettings = { policies: [], warningThresholds: [50, 75, 90, 100],
  outstandingWarningPercent: 50, staleMinutes: 15 };

interface Props {
  settings?: BudgetSettings; onChange: (value: BudgetSettings) => void; onSave: () => void; saving: boolean; changed: boolean;
}

export function AiBudgetPanel({ settings = initial, onChange, onSave, saving, changed }: Props) {
  const [day, setDay] = useState('');
  const [thresholds, setThresholds] = useState(settings.warningThresholds.join(', '));
  const data = useQuery({ queryKey: ['assistant-admin', 'budgets', day], queryFn: ({ signal }) => getAiBudgets(day || undefined, signal),
    refetchInterval: 30000 });
  const policies = data.data?.scopes ?? [];
  const valid = settings.policies.every(p => Number.isFinite(p.limitUsd) && p.limitUsd >= 0 && p.limitUsd <= 100000) &&
    settings.warningThresholds.every(n => Number.isInteger(n) && n >= 1 && n <= 100) &&
    settings.warningThresholds.length <= 10 && new Set(settings.warningThresholds).size === settings.warningThresholds.length &&
    Number.isInteger(settings.staleMinutes) && settings.staleMinutes >= 15 && settings.staleMinutes <= 1440 &&
    Number.isInteger(settings.outstandingWarningPercent) && settings.outstandingWarningPercent >= 1 && settings.outstandingWarningPercent <= 100;
  const editPolicy = (policy: BudgetPolicy) => onChange({
    ...settings, policies: [...settings.policies.filter(p => p.scope !== policy.scope || p.period !== policy.period), policy]
  });
  return <Stack spacing={2}>
    <Typography color="text.secondary" variant="body2">
      Одна операція може враховуватися одночасно в загальному та окремому бюджетах. Показники цих бюджетів перетинаються.
      Доба та місяць визначаються за UTC. Нульовий жорсткий ліміт блокує нові виклики. Вимкнення ліміту зберігає історію витрат.
    </Typography>
    <Typography color="text.secondary" variant="body2">
      Жорсткі ліміти для аналізу матеріалів і постерів потребують чинного тарифу та серверних меж використання токенів.
      Перевірка жорсткого бюджету та створення резерву відбуваються в одній транзакції.
    </Typography>
    {data.data && (!data.data.materialEnvelope || !data.data.posterEnvelope) && <Alert severity="info">
      Межі токенів: аналіз матеріалів — {data.data.materialEnvelope ? 'налаштовано' : 'не налаштовано'} ·
      постери — {data.data.posterEnvelope ? 'налаштовано' : 'не налаштовано'}.
    </Alert>}
    <TextField type="date" label="Дата бюджету (UTC)" value={day || data.data?.day || ''} slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: data.data?.asOf.slice(0, 10) } }}
      onChange={event => setDay(event.target.value)} sx={{ alignSelf: 'start' }} />
    {data.isLoading && <LoadingState />}
    {data.isError && <Alert severity="error">{getApiErrorMessage(data.error)}</Alert>}
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small" aria-label="Ліміти за сферою та періодом">
        <TableHead><TableRow>
          <TableCell>Сфера та період</TableCell><TableCell>Витрати й резерви</TableCell><TableCell>Режим і ліміт</TableCell>
        </TableRow></TableHead>
        <TableBody>{policies.map(view => {
          const { policy, totals } = view;
          const configured = settings.policies.find(p => p.scope === policy.scope && p.period === policy.period) ??
            { ...policy, mode: 'Disabled' as const, limitUsd: 0 };
          const label = scopeNames[policy.scope] + ' · ' + (policy.period === 'Daily' ? 'Доба' : 'Місяць');
          const used = policy.limitUsd > 0 ? Math.min(100, totals.committedUsd * 100 / policy.limitUsd) : 100;
          return <TableRow key={label}>
            <TableCell><Typography variant="body2" fontWeight={700}>{label}</Typography>
              <Typography variant="caption">{view.from} – {view.to} (до початку доби)</Typography></TableCell>
            <TableCell>
              <Typography variant="body2">Розраховано {money(totals.calculatedUsd)} · Зайнято {money(totals.committedUsd)}</Typography>
              <Typography variant="caption" display="block">Активний резерв {money(totals.activeUsd)} · Невизначено {money(totals.unresolvedUsd)}</Typography>
              {totals.unattributedUsd > 0 && <Typography variant="caption" display="block">Невизначений залишок попереднього лічильника {money(totals.unattributedUsd)}</Typography>}
              {!!totals.legacyOverlapUsd && <Typography variant="caption" display="block">Враховано один раз у витратах {money(totals.legacyOverlapUsd)}</Typography>}
              {!!totals.legacyCurrentEstimateUsd && <Typography variant="caption" display="block">Історичні оцінки за поточним тарифом, поза бюджетом {money(totals.legacyCurrentEstimateUsd)}</Typography>}
              {(totals.verifiedAdjustmentUsd !== 0 || totals.adjustmentDeltaUsd !== 0) && <Typography variant="caption" display="block">
                Підтверджено вручну {money(totals.verifiedAdjustmentUsd)} · Зміна резервів {money(totals.adjustmentDeltaUsd)}
              </Typography>}
              {(totals.unpriced > 0 || totals.overruns > 0) && <Typography color="warning.main" variant="caption" display="block">
                Без вартості: {totals.unpriced} · Перевищено резерв: {totals.overruns}
              </Typography>}
              {view.availableUsd != null && <>
                <LinearProgress variant="determinate" value={used} color={view.warningPercent != null ? 'warning' : 'primary'}
                  aria-label={`Використано: ${label}`} sx={{ mt: 0.5 }} />
                <Typography variant="caption">Доступно {money(view.availableUsd)} · {modes[policy.mode]}</Typography>
              </>}
              {view.exhausted && <Typography color="error.main" variant="caption" display="block">Ліміт вичерпано</Typography>}
              {view.limitReached && !view.exhausted && <Typography color="warning.main" variant="caption" display="block">Досягнуто м’якого ліміту</Typography>}
              {view.warningPercent != null && <Typography color="warning.main" variant="caption" display="block">Досягнуто порога {view.warningPercent}%</Typography>}
              {view.outstandingWarning && <Typography color="warning.main" variant="caption" display="block">Значна частина бюджету в резервах</Typography>}
            </TableCell>
            <TableCell sx={{ minWidth: 160 }}>
              <Stack gap={1}>
                <TextField select size="small" label={`Режим: ${label}`} value={configured.mode}
                  onChange={event => editPolicy({ ...configured, mode: event.target.value as BudgetMode })}>
                  {(Object.keys(modes) as BudgetMode[]).map(key => <MenuItem key={key} value={key}>{modes[key]}</MenuItem>)}
                </TextField>
                <TextField type="number" size="small" label={`Ліміт USD: ${label}`} value={configured.limitUsd}
                  disabled={configured.mode === 'Disabled'} slotProps={{ htmlInput: { min: 0, max: 100000, step: 'any' } }}
                  onChange={event => editPolicy({ ...configured, limitUsd: Number(event.target.value) })} />
              </Stack>
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </Box>
    <Stack direction={{ xs: 'column', md: 'row' }} gap={1}>
      <TextField label="Пороги попереджень, %" value={thresholds} onChange={event => {
        const value = event.target.value;
        setThresholds(value);
        onChange({ ...settings, warningThresholds: value.trim() ? value.split(',').map(x => Number(x.trim())) : [] });
      }} helperText="Цілі відсотки через кому" />
      <TextField type="number" label="Попередження про резерви, %" value={settings.outstandingWarningPercent}
        onChange={event => onChange({ ...settings, outstandingWarningPercent: Number(event.target.value) })} />
      <TextField type="number" label="Вважати спробу простроченою після, хв" value={settings.staleMinutes}
        onChange={event => onChange({ ...settings, staleMinutes: Number(event.target.value) })} />
    </Stack>
    {!valid && <Alert severity="error">Перевір межі, цілі числа та повторювані пороги.</Alert>}
    <Button variant="contained" onClick={onSave} disabled={saving || !changed || !valid} sx={{ alignSelf: 'start' }}>
      {saving ? 'Зберігаємо…' : 'Зберегти бюджетні правила'}
    </Button>
    <BudgetCommitments />
  </Stack>;
}

function BudgetCommitments() {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [resolved, setResolved] = useState(false);
  const [selected, setSelected] = useState<BudgetAttempt | null>(null);
  const [late, setLate] = useState(false);
  const data = useQuery({ queryKey: ['assistant-admin', 'budget-attempts', page, resolved],
    queryFn: ({ signal }) => getAiBudgetAttempts(page, resolved, signal), refetchInterval: 30000 });
  const action = useMutation({
    mutationFn: ({ id, input }: { id: string; input: BudgetResolution }) => late
      ? acceptLateAiEvidence(id, input.reason, input.evidence ?? "") : resolveAiBudgetAttempt(id, input),
    retry: false, onSuccess: () => { setSelected(null); void client.invalidateQueries({ queryKey: ['assistant-admin'] }); }
  });
  const attempts = data.data?.items ?? [];
  return <Stack spacing={1}>
    <Typography variant="h6">Зобов’язання та рішення</Typography>
    <FormControlLabel label="Показати журнал рішень" control={<Switch checked={resolved}
      onChange={event => { setResolved(event.target.checked); setPage(1); }} />} />
    {data.isLoading && <LoadingState />}
    {data.isError && <Alert severity="error">{getApiErrorMessage(data.error)}</Alert>}
    {data.data && !attempts.length && <Typography color="text.secondary">Немає спроб на цій сторінці.</Typography>}
    {attempts.map(row => {
      const minutes = Math.max(0, Math.floor((Date.parse(data.data!.asOf) - Date.parse(row.createdAt)) / 60000));
      const sinceDispatch = Date.parse(data.data!.asOf) - Date.parse(row.dispatchedAt ?? row.createdAt);
      const stale = sinceDispatch >= data.data!.staleMinutes * 60000;
      const canResolve = !resolved && (stale || row.completedAt != null) && (row.status === 'Prepared' || row.dispatchedAt != null);
      return <Box key={row.id} sx={{ borderBottom: '1px solid', borderColor: 'divider', py: 1 }}>
        <Typography fontWeight={700}>{row.operation} · {row.model} · {statuses[row.status]}</Typography>
        <Typography variant="body2">Резерв {money(row.reservedUsd)} · {minutes} хв · {
          row.scope ? `Усі операції та ${scopeNames[row.scope]} (доба і місяць)` : 'Попередній облік'
        }</Typography>
        <Typography variant="caption" display="block">Спроба {row.id} · Запит {row.requestId ?? '—'}</Typography>
        <Typography variant="caption" display="block">Створено {row.createdAt} · Початок надсилання {row.dispatchedAt ?? '—'}</Typography>
        <Typography variant="caption" display="block">Запит провайдера {row.providerRequestId ?? '—'} · Модель у відповіді {row.returnedModel ?? '—'}</Typography>
        <Typography variant="body2">{row.resolutionAction ? actions[row.resolutionAction] :
          row.status === 'Prepared' ? 'Надсилання не підтверджено' :
          row.completedAt != null ? 'Вартість не визначено' : stale ? 'Немає зафіксованого завершення або розрахунку' : 'Виконується'}
          {row.error ? ` · ${row.error}` : ''}</Typography>
        <AiLateEvidence json={row.lateEvidenceJson} amendments={row.lateEvidenceAmendmentJson}
          conflicts={row.lateEvidenceConflictJson} pending={row.pendingCompletionJson}
          retryAt={row.pendingCompletionRetryAt} adjustment={row.lateAdjustmentJson} />
        {row.resolutionJson && <ResolutionAudit json={row.resolutionJson} />}
        {canResolve && <Button onClick={() => { action.reset(); setLate(false); setSelected(row); }}>Опрацювати резерв</Button>}
        {resolved && !row.lateAdjustmentJson && canApplyLateEvidence(row.lateEvidenceJson, row.lateEvidenceAmendmentJson) &&
          <Button onClick={() => { action.reset(); setLate(true); setSelected(row); }}>Врахувати пізні дані</Button>}
      </Box>;
    })}
    <Stack direction="row" gap={1}>
      <Button disabled={page === 1 || data.isFetching} onClick={() => setPage(value => value - 1)}>Попередня</Button>
      <Typography sx={{ alignSelf: 'center' }}>Сторінка {page}</Typography>
      <Button disabled={attempts.length < 20 || data.isFetching} onClick={() => setPage(value => value + 1)}>Наступна</Button>
    </Stack>
    {selected && <ResolutionDialog row={selected} late={late} pending={action.isPending} error={action.error}
      onClose={() => setSelected(null)} onSubmit={input => action.mutate({ id: selected.id, input })} />}
  </Stack>;
}

function ResolutionAudit({ json }: { json: string }) {
  const audit = JSON.parse(json) as { admin: string; at: string; previousState: string; reason: string; evidence: string | null; adjustmentUsd: number };
  return <Typography variant="caption" display="block">
    {audit.at} · {audit.admin} · {statuses[audit.previousState]} · {audit.reason}
    {audit.evidence && ` · Доказ: ${audit.evidence}`} · Зміна резерву {money(audit.adjustmentUsd)}
  </Typography>;
}

const counters = [
  ['cachedInput', 'Кешовані вхідні'], ['reasoning', 'Токени міркування'],
  ['textInput', 'Вхідні текстові'], ['imageInput', 'Вхідні зображення'],
  ['textOutput', 'Вихідні текстові'], ['imageOutput', 'Вихідні зображення']
] as const;

function ResolutionDialog({ row, late, pending, error, onClose, onSubmit }: {
  row: BudgetAttempt; late: boolean; pending: boolean; error: unknown; onClose: () => void; onSubmit: (input: BudgetResolution) => void;
}) {
  const prepared = row.status === 'Prepared';
  const allowed: BudgetAction[] = prepared ? ['CancelUndispatched'] : ['AcceptUncertainty', 'VerifiedNoCharge', 'VerifiedUsage'];
  const [action, setAction] = useState<BudgetAction>(allowed[0]);
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reported, setReported] = useState<Record<string, string>>({});
  const [actualModel, setActualModel] = useState(row.returnedModel ?? '');
  const needsEvidence = late || action === 'VerifiedNoCharge' || action === 'VerifiedUsage';
  const needsUsage = !late && action === 'VerifiedUsage';
  const validUsage = !!reported.input && !!reported.output && Object.values(reported)
    .filter(value => value !== '').every(value => Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 2147483647);
  const field = (key: string, label: string) => <TextField key={key} size="small" type="number" label={label}
      value={reported[key] ?? ''} slotProps={{ htmlInput: { min: 0, step: 1 } }}
      onChange={event => setReported(value => ({ ...value, [key]: event.target.value }))} />;
  const submit = () => onSubmit({
    action, reason: reason.trim(), evidence: evidence.trim() || null,
    verifiedUsage: needsUsage ? {
      input: Number(reported.input), output: Number(reported.output), returnedModel: actualModel.trim() || undefined,
      details: Object.fromEntries(counters.filter(([key]) => !!reported[key]).map(([key]) => [key, Number(reported[key])]))
    } : undefined
  });
  return <Dialog open onClose={pending ? undefined : onClose} fullWidth maxWidth="sm">
    <DialogTitle>{late ? 'Врахувати пізні дані' : 'Опрацювати резерв'}</DialogTitle>
    <DialogContent><Stack spacing={2} pt={1}>
      <Typography variant="caption">{row.id}</Typography>
      <Alert severity="warning">Рішення зберігається в журналі. Воно змінює бюджетне зобов’язання цієї спроби.</Alert>
      {!late && <TextField select label="Рішення" value={action} onChange={event => setAction(event.target.value as BudgetAction)}>
        {allowed.map(value => <MenuItem key={value} value={value}>{actions[value]}</MenuItem>)}
      </TextField>}
      <TextField required label="Підстава" value={reason} onChange={event => setReason(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
      <TextField label="Посилання або ідентифікатор доказу" required={needsEvidence} value={evidence}
        onChange={event => setEvidence(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
      {needsUsage && <>
        <TextField label="Підтверджена модель у відповіді" value={actualModel} onChange={event => setActualModel(event.target.value)} />
        {field('input', 'Усього вхідних токенів')}{field('output', 'Усього вихідних токенів')}
        {counters.map(([key, label]) => field(key, label))}
      </>}
      {error != null && <Alert severity="error">{getApiErrorMessage(error)}</Alert>}
    </Stack></DialogContent>
    <DialogActions><Button onClick={onClose} disabled={pending}>Скасувати</Button>
      <Button onClick={submit} variant="contained"
        disabled={pending || !reason.trim() || (needsEvidence && !evidence.trim()) || (needsUsage && !validUsage)}>
        {pending ? 'Застосовуємо…' : 'Підтвердити рішення'}
      </Button></DialogActions>
  </Dialog>;
}
