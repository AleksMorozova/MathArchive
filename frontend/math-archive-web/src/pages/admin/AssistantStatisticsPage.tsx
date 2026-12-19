import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { getAssistantRequest, getAssistantRequests, getAssistantStatistics } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { LoadingState } from '../../components/StateView';
import { analyticsBoundaries, presetDates } from '../../utils/analyticsDates';
import { DashboardSection, MetricBars, Metrics, count, duration, money, successRate } from './AiDashboard';
const agentNames: Record<string, string> = { TutorAgent: 'Пояснення', ExerciseAgent: 'Вправи', VerifierAgent: 'Перевірка', RouterAgent: 'Маршрутизація', SearchAgent: 'Пошук', Embedding: 'Ембединг' };
const agentLabel = (name: string) => agentNames[name] ?? name;
const intentLabels: Record<string, string> = { Search: 'Пошук', Explain: 'Пояснення', GenerateExercises: 'Вправи', Solve: 'Розв’язання', CheckSolution: 'Перевірка', Mixed: 'Змішаний запит', Unknown: 'Не визначено' };
const statusLabels: Record<string, string> = {
  Succeeded: 'Успішно', Started: 'Розпочато', Failed: 'Помилка', Cancelled: 'Скасовано', TimedOut: 'Час вичерпано',
  RateLimited: 'Обмежено частоту', DailyBudget: 'Денний бюджет', RequestBudget: 'Бюджет запиту',
  VerificationFailed: 'Не пройшов перевірку', Disabled: 'Вимкнено',
};
function readRows<T>(json: string): T[] {
  try {
    const data: unknown = JSON.parse(json);
    return Array.isArray(data) ? data.filter(row => row != null && typeof row === 'object') : [];
  } catch { return []; }
}
interface Execution { AgentName: string; Model: string; InputTokens: number; OutputTokens: number; CostUsd: number; DurationMs: number; Success: boolean; IsParallel: boolean; ErrorCategory?: string }
interface Source { MaterialId: string; Title: string }
export function AssistantStatisticsPage() {
  const client = useQueryClient();
  const [dates, setDates] = useState(() => presetDates(1));
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const range = analyticsBoundaries(dates.from, dates.to);
  const stats = useQuery({ queryKey: ['assistant-admin', 'stats', range], queryFn: ({ signal }) => getAssistantStatistics(range!, signal), enabled: !!range });
  const requests = useQuery({ queryKey: ['assistant-admin', 'requests', range, page], queryFn: ({ signal }) => getAssistantRequests(range!, page, signal), enabled: !!range });
  const detail = useQuery({ queryKey: ['assistant-admin', 'detail', selected], queryFn: ({ signal }) => getAssistantRequest(selected!, signal), enabled: !!selected });
  const refresh = () => { for (const key of ['stats', 'requests', 'detail']) void client.invalidateQueries({ queryKey: ['assistant-admin', key] }); };
  const data = stats.data;
  return <Stack gap={3}>
    <Typography variant="h3">Статистика AI-помічника</Typography>
    {[stats, requests].filter(q => q.isError).map((q, i) => <Alert key={i} severity="error">{getApiErrorMessage(q.error)}</Alert>)}
    <Typography variant="h5">Статистика за період</Typography>
    <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}><Button onClick={() => { setDates(presetDates(1)); setPage(1); }}>Сьогодні</Button><Button onClick={() => { setDates(presetDates(7)); setPage(1); }}>Останні 7 днів</Button><TextField type="date" label="Від" value={dates.from} InputLabelProps={{ shrink: true }} onChange={e => { setDates({ ...dates, from: e.target.value }); setPage(1); }} /><TextField type="date" label="До" value={dates.to} InputLabelProps={{ shrink: true }} onChange={e => { setDates({ ...dates, to: e.target.value }); setPage(1); }} /><Button onClick={refresh}>Оновити</Button></Stack>
    {!range && <Alert severity="warning">Перевір дати періоду.</Alert>}
    {stats.isLoading && <LoadingState />}
    {data && <>
      <DashboardSection title="Огляд">
        <Metrics items={[['Запитів', data.requests], ['Частка успішних', successRate(data.succeeded, data.requests)],
          ['Орієнтовна вартість', money(data.costUsd)], ['Вартість / запит', data.requests ? money(data.costUsd / data.requests) : '—'],
          ['Середня тривалість', data.requests ? duration(data.averageDurationMs) : '—'], ['Викликів LLM', data.llmCalls]]} />
        <Typography variant="body2" color="text.secondary">Успішний статус означає, що система завершила запит. Математичну правильність відповіді оцінюють окремо.</Typography>
      </DashboardSection>
      <DashboardSection title="Надійність і використання">
        <Metrics items={[['Неуспішних', data.failed], ['Обмежено частоту', data.rateLimited], ['Вичерпано бюджет', data.budgetRejected],
          ['Повторів', data.retries], ['Пошуків RAG', data.ragSearches], ['Отримано фрагментів', data.retrievedChunks],
          ['Пік одночасних запитів', data.peakConcurrency ?? '—'], ['Денних ідентифікаторів', data.activeUsers],
          ['Вхідних токенів', data.inputTokens], ['Вихідних токенів', data.outputTokens]]} />
        <Typography variant="body2" color="text.secondary">Денні ідентифікатори змінюються щодня. Це оцінка активності, а не кількість унікальних учнів.</Typography>
      </DashboardSection>
      <DashboardSection title="Робота агентів">
        {data.agents.length === 0 ? <Typography color="text.secondary">За цей період викликів немає.</Typography> :
          <Box sx={{ overflowX: 'auto' }}><Table size="small" aria-label="Робота агентів"><TableHead><TableRow>{['Агент', 'Викликів', 'Помилок', 'Вхідні / вихідні токени', 'Вартість', 'Середній час'].map(x => <TableCell key={x}>{x}</TableCell>)}</TableRow></TableHead>
            <TableBody>{data.agents.map(a => <TableRow key={a.agentName}><TableCell>{agentLabel(a.agentName)}</TableCell><TableCell align="right">{count(a.calls)}</TableCell><TableCell align="right">{count(a.failures)}</TableCell><TableCell align="right">{count(a.inputTokens)} / {count(a.outputTokens)}</TableCell><TableCell align="right">{money(a.costUsd)}</TableCell><TableCell align="right">{duration(a.averageDurationMs)}</TableCell></TableRow>)}</TableBody>
          </Table></Box>}
      </DashboardSection>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'repeat(2,minmax(0,1fr))' }, gap: 2 }}>
        <MetricBars title="Вартість за агентами" rows={data.agents.map(a => ({ label: agentLabel(a.agentName), value: a.costUsd }))} format={money} />
        <MetricBars title="Токени за агентами" rows={data.agents.map(a => ({ label: agentLabel(a.agentName), value: a.inputTokens + a.outputTokens }))} />
        <MetricBars title="Виклики за агентами" rows={data.agents.map(a => ({ label: agentLabel(a.agentName), value: a.calls }))} />
        <MetricBars title="Середня тривалість за агентами" rows={data.agents.map(a => ({ label: agentLabel(a.agentName), value: a.averageDurationMs }))} format={duration} />
        {([['Поширені наміри', data.intents], ['Поширені теми', data.topics], ['Запити за годинами (UTC)', data.hoursUtc]] as const)
          .map(([title, values]) => <MetricBars key={title} title={title} rows={(values ?? []).map(row => ({ label: title === 'Поширені наміри' ? (intentLabels[row.label] ?? row.label) : row.label, value: row.requests }))} />)}
      </Box>
    </>}
    <Typography variant="h5">Останні запити</Typography>
    {requests.isLoading && <LoadingState />}
    <Box sx={{ overflowX: 'auto' }}><Table><TableHead><TableRow>{['Час', 'Запитання', 'Клас', 'Намір', 'Токенів', 'Вартість', 'Тривалість', 'Статус'].map(x => <TableCell key={x}>{x}</TableCell>)}</TableRow></TableHead><TableBody>{requests.data?.map(r => <TableRow key={r.id}><TableCell>{new Date(r.createdAt).toLocaleString('uk-UA')}</TableCell><TableCell><Button onClick={() => setSelected(r.id)}>{r.queryPreview}</Button></TableCell><TableCell>{r.grade ?? '—'}</TableCell><TableCell>{intentLabels[r.intent] ?? r.intent}</TableCell><TableCell>{count(r.inputTokens + r.outputTokens)}</TableCell><TableCell>{money(r.costUsd)}</TableCell><TableCell>{duration(r.durationMs)}</TableCell><TableCell><Chip size="small" label={statusLabels[r.status] ?? r.status} color={r.status === 'Succeeded' ? 'success' : 'default'} /></TableCell></TableRow>)}</TableBody></Table></Box>
    {requests.data?.length === 0 && <Typography>Запитів за цей період немає.</Typography>}
    <Stack direction="row"><Button disabled={page === 1 || requests.isFetching} onClick={() => setPage(page - 1)}>Назад</Button><Typography sx={{ p: 1 }}>Сторінка {page}</Typography><Button disabled={requests.data?.length !== 20 || requests.isFetching} onClick={() => setPage(page + 1)}>Далі</Button></Stack>
    <Dialog open={!!selected} onClose={() => setSelected(null)} fullWidth maxWidth="md"><DialogTitle>Деталі запиту</DialogTitle><DialogContent>{detail.isLoading && <LoadingState />}{detail.isError && <Alert severity="error">{getApiErrorMessage(detail.error)}</Alert>}{detail.data && <Stack gap={2}><Typography sx={{ whiteSpace: 'pre-wrap' }}>{detail.data.query}</Typography><Typography>Намір: {intentLabels[detail.data.intent] ?? detail.data.intent} · Статус: {statusLabels[detail.data.status] ?? detail.data.status} · Повторів: {detail.data.retries} · Фрагментів: {detail.data.retrievedChunks}</Typography>{readRows<Execution>(detail.data.executionsJson).map((e, i) => <Typography key={i}>{i+1}. {agentLabel(e.AgentName)}{e.IsParallel ? ' (паралельно)' : ''} · {e.Model} · {e.InputTokens}/{e.OutputTokens} токенів · {money(e.CostUsd)} · {e.DurationMs} мс · {e.Success ? 'Успішно' : e.ErrorCategory}</Typography>)}<Typography variant="h6">Отримані матеріали</Typography>{readRows<Source>(detail.data.sourcesJson).map(s => <Typography key={s.MaterialId}>{s.Title}</Typography>)}<Typography variant="h6">Відповідь</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.data.answer || 'Відповіді немає.'}</Typography></Stack>}</DialogContent><DialogActions><Button onClick={() => setSelected(null)}>Закрити</Button></DialogActions></Dialog>
  </Stack>;
}
