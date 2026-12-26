import { ExecutionTimeline, RequestCostMetrics } from './AiRequestObservation';
import { AiAccountingSummary } from './AiAccountingSummary';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Chip, Drawer, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tab, Tabs, TextField, MenuItem, Paper, Typography } from '@mui/material';
import { getAssistantRequest, getAssistantRequests, getAssistantStatistics } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { LoadingState } from '../../components/StateView';
import { analyticsBoundaries, presetDates } from '../../utils/analyticsDates';
import { Dashboard, DashboardSection, DateControls, Comparison, Distribution, Metrics, Timeline, TokenMix, analyticsGrid, count, duration, money, panelStyle, successRate } from './AiDashboard';
const agentNames: Record<string, string> = { TutorAgent: 'Пояснення', ExerciseAgent: 'Вправи', VerifierAgent: 'Перевірка', RouterAgent: 'Маршрутизація', SearchAgent: 'Пошук', Embedding: 'Ембединг' };
const agentColors: Record<string, string> = {
  TutorAgent: '#b74a19', VerifierAgent: '#2865a2', Embedding: '#087f78',
  SearchAgent: '#526780', ExerciseAgent: '#7752a6', RouterAgent: '#6f5931',
};
const tabs = ['Огляд', 'Агенти', 'Надійність', 'Історія запитів'];
const agentMetrics = { costUsd: 'Орієнтовна вартість', calls: 'Виклики', averageDurationMs: 'Середня тривалість', tokens: 'Токени' } as const;
const agentLabel = (name: string) => agentNames[name] ?? name;
const intentLabels: Record<string, string> = { Search: 'Пошук', Explain: 'Пояснення', GenerateExercises: 'Вправи', Solve: 'Розв’язання', CheckSolution: 'Перевірка', Mixed: 'Змішаний запит', Unknown: 'Не визначено' };
const statusLabels: Record<string, string> = {
  Succeeded: 'Успішно', Started: 'Розпочато', Failed: 'Помилка', Cancelled: 'Скасовано', TimedOut: 'Час вичерпано',
  RateLimited: 'Обмежено частоту', DailyBudget: 'Ліміт витрат AI', RequestBudget: 'Бюджет запиту',
  VerificationFailed: 'Не пройшов перевірку', Disabled: 'Вимкнено',
};
function readRows<T>(json: string): T[] {
  try {
    const data: unknown = JSON.parse(json);
    return Array.isArray(data) ? data.filter(row => row != null && typeof row === 'object') : [];
  } catch { return []; }
}
interface Execution { AgentName: string; Model: string; InputTokens: number | null; OutputTokens: number | null; CostUsd: number | null; DurationMs: number; Success: boolean; IsParallel: boolean; ErrorCategory?: string }
interface Source { MaterialId: string; Title: string }
export function AssistantStatisticsPage() {
  const client = useQueryClient();
  const [dates, setDates] = useState(() => presetDates(1));
  const [tab, setTab] = useState(0);
  const [metric, setMetric] = useState<keyof typeof agentMetrics>('costUsd');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const range = analyticsBoundaries(dates.from, dates.to);
  const stats = useQuery({ queryKey: ['assistant-admin', 'stats', range], queryFn: ({ signal }) => getAssistantStatistics(range!, signal), enabled: !!range });
  const requests = useQuery({ queryKey: ['assistant-admin', 'requests', range, page], queryFn: ({ signal }) => getAssistantRequests(range!, page, signal), enabled: !!range && tab === 3 });
  const detail = useQuery({ queryKey: ['assistant-admin', 'detail', selected], queryFn: ({ signal }) => getAssistantRequest(selected!, signal), enabled: !!selected });
  const refresh = () => { for (const key of ['stats', 'requests', 'detail']) void client.invalidateQueries({ queryKey: ['assistant-admin', key] }); };
  const data = stats.data;
  const changeDates = (value: typeof dates) => { setDates(value); setPage(1); setSelected(null); };
  const agentRows = data?.agents.map(agent => ({
    label: agentLabel(agent.agentName), color: agentColors[agent.agentName],
    value: metric === 'tokens' ? agent.inputTokens + agent.outputTokens : agent[metric],
  })).sort((a, b) => b.value - a.value) ?? [];
  const agents = data?.agents.slice().sort((a, b) => {
    const value = (agent: typeof a) => metric === 'tokens' ? agent.inputTokens + agent.outputTokens : agent[metric];
    return value(b) - value(a);
  }) ?? [];
  const agentCost = agents.reduce((total, agent) => total + agent.costUsd, 0);
  return <Dashboard title="Статистика AI-помічника" description="Навчальні запити · робота агентів, витрати й технічна надійність">
    {data?.accounting && <AiAccountingSummary totals={data.accounting} />}
    <Paper variant="outlined" sx={{ ...panelStyle, py: 1.5 }}>
      <DateControls inline {...dates} onDate={(field, value) => changeDates({ ...dates, [field]: value })}
        onPreset={days => changeDates(presetDates(days))}><Button size="small" onClick={refresh}>Оновити</Button></DateControls>
    </Paper>
    {!range && <Alert severity="warning">Перевір дати періоду.</Alert>}
    <Tabs value={tab} onChange={(_, value) => { setTab(value); setSelected(null); }} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
      aria-label="Звіти AI-помічника" sx={{ borderBottom: '1px solid', borderColor: 'divider', minHeight: 44 }}>
      {tabs.map((label, index) => <Tab key={label} id={`ai-stats-tab-${index}`} aria-controls={tab === index ? `ai-stats-panel-${index}` : undefined} label={label} />)}
    </Tabs>
    <Stack role="tabpanel" id={`ai-stats-panel-${tab}`} aria-labelledby={`ai-stats-tab-${tab}`} gap={2.5} sx={{ minWidth: 0 }}>
      {tab !== 3 && stats.isError && <Alert severity="error">{getApiErrorMessage(stats.error)}</Alert>}
      {tab !== 3 && stats.isLoading && <LoadingState />}
      {tab === 0 && data && <>
        <Metrics primary items={[
          ['Орієнтовна вартість', money(data.costUsd), 'Записані оцінки в обраному періоді'],
          ['Запитів', data.requests, `${count(data.llmCalls)} викликів LLM`],
          ['Технічний успіх', successRate(data.succeeded, data.requests), `${count(data.succeeded)} успішних · ${count(data.failed)} неуспішних`],
          ['Середня тривалість', data.requests ? duration(data.averageDurationMs) : '—', 'Від початку запиту до завершення'],
        ]} />
        {data.economics && <RequestCostMetrics data={data.economics} />}
        {data.requests === 0 ? <Alert severity="info">Запитів за цей період немає.</Alert> : <>
          <Box sx={analyticsGrid}>
            <Timeline title={data.daysUtc ? 'Запити за днями (UTC)' : 'Запити за годинами (UTC)'}
              rows={data.daysUtc ? data.daysUtc.map(row => ({ label: row.label, value: row.requests })) :
                (data.hoursUtc ?? []).map(row => ({ label: row.label, value: row.requests }))} />
            <Timeline title="Орієнтовна вартість за днями (UTC)" rows={(data.daysUtc ?? []).map(row => ({ label: row.label, value: row.costUsd }))} format={money} line />
            <Distribution title="Орієнтовна вартість за агентами" rows={data.agents.map(a => ({ label: agentLabel(a.agentName), value: a.costUsd, color: agentColors[a.agentName] }))} />
            <Comparison title="Наміри користувачів" rows={(data.intents ?? []).map(row => ({ label: intentLabels[row.label] ?? row.label, value: row.requests }))} />
          </Box>
          <TokenMix input={data.inputTokens} output={data.outputTokens} />
        </>}
      </>}
      {tab === 1 && data && <>
        <Comparison title="Порівняння агентів" rows={agentRows} format={metric === 'costUsd' ? money : metric === 'averageDurationMs' ? duration : count}>
          <TextField select size="small" label="Метрика агента" value={metric} onChange={event => setMetric(event.target.value as typeof metric)} sx={{ width: 'min(100%,300px)' }}>
            {Object.entries(agentMetrics).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
          </TextField>
        </Comparison>
        {agents.length > 0 && <DashboardSection title="Деталі виконання" description="Виклики охоплюють генерацію, ембединги та пошук. Загальна кількість викликів LLM наведена в огляді.">
          <Box sx={{ overflowX: 'auto' }} tabIndex={0} aria-label="Таблиця агентів">
            <Table size="small" sx={{ minWidth: 740, '& td': { fontVariantNumeric: 'tabular-nums' } }}>
              <TableHead><TableRow>{['Агент', 'Виклики', 'Помилки', 'Вхідні токени', 'Вихідні токени', 'Орієнтовна вартість', 'Частка вартості', 'Середній час'].map((label, index) => <TableCell key={label} align={index === 0 ? 'left' : 'right'}>{label}</TableCell>)}</TableRow></TableHead>
              <TableBody>{agents.map(a => <TableRow key={a.agentName}>
                <TableCell><Stack direction="row" alignItems="center" gap={1}><Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '3px', bgcolor: agentColors[a.agentName] ?? 'text.secondary' }} />{agentLabel(a.agentName)}</Stack></TableCell>
                <TableCell align="right">{count(a.calls)}</TableCell><TableCell align="right">{count(a.failures)}</TableCell>
                <TableCell align="right">{count(a.inputTokens)}</TableCell><TableCell align="right">{count(a.outputTokens)}</TableCell>
                <TableCell align="right">{money(a.costUsd)}</TableCell><TableCell align="right">{successRate(a.costUsd, agentCost)}</TableCell><TableCell align="right">{duration(a.averageDurationMs)}</TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </Box>
        </DashboardSection>}
      </>}
      {tab === 2 && data && <>
        <Typography variant="body2" color="text.secondary">Технічний успіх означає завершення запиту. Математичну правильність оцінюють окремо.</Typography>
        {data.requests > 0 && data.failed === 0 && <Alert severity="success">За період технічних збоїв не зафіксовано.</Alert>}
        <DashboardSection title="Виконання запитів"><Metrics items={[
          ['Успішні', data.succeeded], ['Неуспішні', data.failed], ['Обмежено частоту', data.rateLimited],
          ['Вичерпано бюджет', data.budgetRejected], ['Повтори', data.retries],
        ]} /></DashboardSection>
        <Box sx={analyticsGrid}>
          <DashboardSection title="Пошук у матеріалах"><Metrics items={[[ 'Пошуки RAG', data.ragSearches], ['Отримані фрагменти', data.retrievedChunks]]} /></DashboardSection>
          <DashboardSection title="Навантаження" description="Денні ідентифікатори показують активність і можуть належати тим самим учням.">
            <Metrics items={[[ 'Пік одночасних запитів', data.peakConcurrency ?? '—'], ['Денні ідентифікатори', data.activeUsers]]} />
          </DashboardSection>
        </Box>
        {!!data.topics?.length && <Comparison title="Поширені теми" rows={data.topics.map(row => ({ label: row.label, value: row.requests }))} />}
      </>}
      {tab === 3 && <DashboardSection title="Історія за вибраний період">
        {requests.isLoading && <LoadingState />}
        {requests.isError && <Alert severity="error">{getApiErrorMessage(requests.error)}</Alert>}
        {requests.data?.length === 0 && <Typography>Запитів за цей період немає.</Typography>}
        {!!requests.data?.length && <Box sx={{ overflowX: 'auto' }} tabIndex={0} aria-label="Таблиця запитів">
          <Table size="small" sx={{ minWidth: 740, '& td': { fontVariantNumeric: 'tabular-nums' } }}>
            <TableHead><TableRow>{['Час', 'Запитання', 'Клас', 'Намір', 'Токени', 'Орієнтовна вартість', 'Тривалість', 'Статус'].map((label, index) => <TableCell key={label} align={index >= 4 && index <= 6 ? 'right' : 'left'}>{label}</TableCell>)}</TableRow></TableHead>
            <TableBody>{requests.data.map(r => <TableRow key={r.id}>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(r.createdAt).toLocaleString('uk-UA')}</TableCell>
              <TableCell sx={{ width: '30%', minWidth: 160, maxWidth: 300 }}><Button size="small" onClick={() => setSelected(r.id)} sx={{ px: 0, textAlign: 'left', justifyContent: 'flex-start', overflowWrap: 'anywhere' }}><Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{r.queryPreview}</Box></Button></TableCell>
              <TableCell>{r.grade ?? '—'}</TableCell><TableCell>{intentLabels[r.intent] ?? r.intent}</TableCell>
              <TableCell align="right">{count(r.inputTokens + r.outputTokens)}</TableCell><TableCell align="right">{money(r.costUsd)}</TableCell>
              <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{duration(r.durationMs)}</TableCell>
              <TableCell><Chip size="small" label={statusLabels[r.status] ?? r.status} color={r.status === 'Succeeded' ? 'success' : r.status === 'Failed' ? 'error' : 'default'} /></TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </Box>}
        {(page > 1 || requests.data?.length === 20) && <Stack direction="row" alignItems="center" flexWrap="wrap">
          <Button disabled={page === 1 || requests.isFetching} onClick={() => setPage(page - 1)}>Назад</Button>
          <Typography variant="body2">Сторінка {page}</Typography>
          <Button disabled={requests.data?.length !== 20 || requests.isFetching} onClick={() => setPage(page + 1)}>Далі</Button>
        </Stack>}
      </DashboardSection>}
    </Stack>
    <Drawer anchor="right" open={!!selected} onClose={() => setSelected(null)} slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'ai-request-detail-title', sx: { width: 'min(100%, 580px)', p: 2.5 } } }}><Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ mb: 2 }}><Typography id="ai-request-detail-title" component="h2" variant="h6">Деталі запиту</Typography><Button onClick={() => setSelected(null)}>Закрити</Button></Stack>{detail.isLoading && <LoadingState />}{detail.isError && <Alert severity="error">{getApiErrorMessage(detail.error)}</Alert>}{detail.data && <Stack gap={2}><Box component="details"><Typography component="summary">Текст запитання</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.data.query}</Typography></Box><Typography>Намір: {intentLabels[detail.data.intent] ?? detail.data.intent} · Статус: {statusLabels[detail.data.status] ?? detail.data.status} · Повторів: {detail.data.retries} · Фрагментів: {detail.data.retrievedChunks}</Typography>{readRows<Execution>(detail.data.executionsJson).map((e, i) => <Typography key={i}>{i+1}. {agentLabel(e.AgentName)}{e.IsParallel ? ' (паралельно)' : ''} · {e.Model} · {e.InputTokens ?? '—'}/{e.OutputTokens ?? '—'} токенів · {money(e.CostUsd)} · {e.DurationMs} мс · {e.Success ? 'Успішно' : e.ErrorCategory}</Typography>)}<ExecutionTimeline request={detail.data} /><Typography variant="h6">Отримані матеріали</Typography>{readRows<Source>(detail.data.sourcesJson).map(s => <Typography key={s.MaterialId}>{s.Title}</Typography>)}<Box component="details"><Typography component="summary">Текст відповіді</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.data.answer || 'Відповіді немає.'}</Typography></Box></Stack>}</Drawer>
  </Dashboard>;
}
