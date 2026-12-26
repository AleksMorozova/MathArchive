import { AiBudgetPanel } from './AiBudgetPanel';
import { RagObservationSummary } from './AiObservabilityPanel';
import { AiOperationPricing } from './AiOperationPricing';
import { AiAccountingSummary } from './AiAccountingSummary';
import { useEffect, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, LinearProgress, MenuItem, Stack, Switch, Tab, Tabs, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { getAssistantDailyBudget, getAssistantSettings, getRagStatus, reindexRag, saveAssistantSettings, saveRagText, getRagText, extractRagVision, scheduleRagIndexing } from '../../api/aiApi';
import { getApiErrorMessage } from '../../api/apiErrors';
import { LoadingState } from '../../components/StateView';
import { Dashboard, DashboardSection, Metrics, count, money, panelStyle } from './AiDashboard';
import type { AssistantSettings } from '../../types/assistant';

const labels: Record<Exclude<keyof AssistantSettings, 'spending'>, string> = {
  enabled: 'Публічний AI-помічник увімкнений', ragEnabled: 'RAG / автоматична індексація', tutorEnabled: 'Пояснення', exerciseEnabled: 'Вправи', verifierEnabled: 'Перевірка відповідей', generalKnowledgeFallback: 'Загальні математичні знання', llmRouterEnabled: 'AI-маршрутизація',
  tutorModel: 'Модель пояснень', exerciseModel: 'Модель вправ', verifierModel: 'Модель перевірки', routerModel: 'Модель маршрутизації', embeddingModel: 'Модель embeddings', visionModel: 'Модель OCR (порожня — OpenAI:Model)',
  topK: 'Кількість фрагментів', minimumRelevance: 'Мінімальна релевантність (0–1)', chunkCharacters: 'Символів у фрагменті', chunkOverlapCharacters: 'Перекриття, символів', maxDocumentCharacters: 'Максимум символів документа',
  maxPromptLength: 'Максимум символів запитання', maxInputTokens: 'Максимум вхідних токенів', maxOutputTokens: 'Вихідних токенів за виклик', maxAgentCalls: 'Максимум викликів агентів', maxLlmCalls: 'Максимум викликів LLM', maxRetries: 'Максимум повторів', timeoutSeconds: 'Час запиту, секунд',
  maxRequestCostUsd: 'Бюджет запиту, USD', dailyBudgetUsd: 'Денний бюджет, USD', requestsPerIdentityPerMinute: 'Запитів з адреси/користувача за хвилину', globalRequestsPerMinute: 'Запитів сайту за хвилину', maxConcurrentRequests: 'Одночасних запитів', retentionDays: 'Зберігати запитання та відповіді, днів'
};

const toggleDescriptions: Partial<Record<keyof AssistantSettings, string>> = {
  enabled: 'Дозволяє учням користуватися AI-помічником на сайті. Вимкнення не змінює підготовлений індекс.',
  ragEnabled: 'Дозволяє індексацію, пошук і окремо підтверджене OCR. Працює без публічного помічника.',
  tutorEnabled: 'Дозволяє пояснювати теми, розв’язувати задачі та перевіряти розв’язання.',
  exerciseEnabled: 'Дозволяє створювати навчальні вправи за запитом.',
  verifierEnabled: 'Перевіряє згенерований текст окремим викликом. Це потребує додаткового часу й токенів.',
  generalKnowledgeFallback: 'Дозволяє загальне пояснення, якщо в архіві немає відповідного матеріалу.',
  llmRouterEnabled: 'Використовує додатковий виклик моделі, коли намір не визначено правилами.',
};
const groups: { label: string; keys: (keyof AssistantSettings)[]; help: string }[] = [
  { label: 'Можливості', keys: ['enabled', 'ragEnabled', 'tutorEnabled', 'exerciseEnabled', 'verifierEnabled', 'generalKnowledgeFallback', 'llmRouterEnabled'], help: 'Щоб зупинити всі платні операції помічника та RAG, вимкни обидва перемикачі й збережи налаштування.' },
  { label: 'Моделі', keys: ['tutorModel', 'exerciseModel', 'verifierModel', 'routerModel', 'embeddingModel', 'visionModel'], help: 'Порожні поля моделей генерації та OCR використовують OpenAI:Model. Для embeddings потрібна назва моделі. Після зміни моделі embeddings переіндексуй матеріали.' },
  { label: 'Пошук та індекс', keys: ['topK', 'minimumRelevance', 'chunkCharacters', 'chunkOverlapCharacters', 'maxDocumentCharacters'], help: 'Більше фрагментів дає більше контексту. Вищий поріг відсіює слабші збіги. Після зміни розміру або перекриття фрагментів переіндексуй матеріали.' },
  { label: 'Бюджет і токени', keys: ['dailyBudgetUsd', 'maxRequestCostUsd', 'maxPromptLength', 'maxInputTokens', 'maxOutputTokens'], help: 'Денний ліміт застосовується до резервів доби UTC. Більший контекст і довша відповідь можуть збільшити орієнтовну вартість.' },
  { label: 'Виконання', keys: ['maxAgentCalls', 'maxLlmCalls', 'maxRetries', 'timeoutSeconds', 'requestsPerIdentityPerMinute', 'globalRequestsPerMinute', 'maxConcurrentRequests', 'retentionDays'], help: 'Ліміти керують навантаженням і тривалістю запитів. Строк зберігання стосується журналу запитань та відповідей.' },
];
const limits: Partial<Record<keyof AssistantSettings, [number, number]>> = {
  topK: [1, 10], minimumRelevance: [0, 1], chunkCharacters: [1000, 4000], chunkOverlapCharacters: [0, 1999],
  maxDocumentCharacters: [4000, 500000], maxPromptLength: [100, 8000], maxInputTokens: [1000, 100000], maxOutputTokens: [100, 4000],
  maxAgentCalls: [1, 12], maxLlmCalls: [1, 10], maxRetries: [0, 2], timeoutSeconds: [5, 120],
  maxRequestCostUsd: [0, 1], dailyBudgetUsd: [0, 100], requestsPerIdentityPerMinute: [1, 120],
  globalRequestsPerMinute: [30, 600], maxConcurrentRequests: [1, 60], retentionDays: [1, 365],
};
const fractional = new Set<keyof AssistantSettings>(['minimumRelevance', 'maxRequestCostUsd', 'dailyBudgetUsd']);
function fieldError(key: keyof AssistantSettings, draft: AssistantSettings) {
  const value = draft[key];
  const range = limits[key];
  if (key === 'embeddingModel' && !draft.embeddingModel.trim()) return 'Вкажи модель embeddings.';
  if (key === 'maxRequestCostUsd' && value === 0) return 'Бюджет запиту має бути більшим за нуль.';
  if (key === 'chunkOverlapCharacters' && draft.chunkOverlapCharacters >= Math.floor(draft.chunkCharacters / 2)) return 'Менше половини довжини фрагмента.';
  if (typeof value === 'number' && range && (!Number.isFinite(value) || value < range[0] || value > range[1] || (!fractional.has(key) && !Number.isInteger(value)))) return `Допустимо ${range[0]}–${range[1]}${fractional.has(key) ? '' : ', ціле число'}.`;
  if (typeof value === 'string' && value.length > 100) return 'Максимум 100 символів.';
  return undefined;
}
function UnsavedSettingsGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(dirty);
  return <Dialog open={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} aria-labelledby="ai-unsaved-title">
    <DialogTitle id="ai-unsaved-title">Залишити незбережені налаштування?</DialogTitle>
    <DialogActions><Button onClick={() => blocker.reset?.()}>Залишитися</Button><Button onClick={() => blocker.proceed?.()}>Вийти без збереження</Button></DialogActions>
  </Dialog>;
}

const pricingStages: Record<string, string> = {
  RouterAgent: 'Маршрутизація', TutorAgent: 'Пояснення', ExerciseAgent: 'Вправи', VerifierAgent: 'Перевірка',
  Embedding: 'Векторизація запиту', IndexEmbedding: 'Векторизація матеріалів', IndexVision: 'OCR',
  MaterialAnalysis: 'Аналіз матеріалів', ImagePosterTransformation: 'Генерація постерів'
};
const readinessLabels: Record<string, string> = {
  Ready: 'Тариф доступний', Disabled: 'Вимкнено', MissingTariff: 'Немає чинного тарифу',
  UnsupportedModel: 'Модель не підтримується', StandardOnly: 'Доступний лише стандартний тариф'
};

export function AssistantAdminPage({ protectNavigation = false }: { protectNavigation?: boolean }) {
  const client = useQueryClient();
  const [tab, setTab] = useState(0);
  const [showBudgets, setShowBudgets] = useState(false);
  const [showIndexAnalysis, setShowIndexAnalysis] = useState(false);
  const [saved, setSaved] = useState<AssistantSettings | null>(null);
  const [draft, setDraft] = useState<AssistantSettings | null>(null);
  const [confirmation, setConfirmation] = useState(false);
  const [visionConfirmation, setVisionConfirmation] = useState<string | null>(null);
  const [material, setMaterial] = useState('');
  const [text, setText] = useState('');
  const settings = useQuery({ queryKey: ['assistant-admin', 'settings'], queryFn: ({ signal }) => getAssistantSettings(signal) });
  useEffect(() => { if (settings.data && draft === null) { setDraft(settings.data); setSaved(settings.data); } }, [settings.data, draft]);
  const daily = useQuery({ queryKey: ['assistant-admin', 'daily'], queryFn: ({ signal }) => getAssistantDailyBudget(signal), refetchInterval: 30000 });
  const rag = useQuery({ queryKey: ['assistant-admin', 'rag'], queryFn: ({ signal }) => getRagStatus(signal), refetchInterval: 3000 });
  const extraction = useQuery({ queryKey: ['assistant-admin', 'text', material], queryFn: ({ signal }) => getRagText(material, signal), enabled: !!material });
  const [hydratedMaterial, setHydratedMaterial] = useState('');
  useEffect(() => { if (extraction.data && hydratedMaterial !== material) { setText(extraction.data.text); setHydratedMaterial(material); } }, [extraction.data, hydratedMaterial, material]);
  const refresh = () => { void client.invalidateQueries({ queryKey: ['assistant-admin'] }); void client.invalidateQueries({ queryKey: ['assistant'] }); };
  const save = useMutation({ mutationFn: saveAssistantSettings, onSuccess: (_, value) => { setSaved(value); refresh(); }, retry: false });
  const dirty = !!draft && !!saved && ((Object.keys(labels) as (keyof AssistantSettings)[]).some(key => draft[key] !== saved[key]) ||
    draft.spending !== saved.spending);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const invalidGroup = draft ? groups.findIndex(group => group.keys.some(key => fieldError(key, draft))) : -1;
  const reindex = useMutation({ mutationFn: reindexRag, onSettled: refresh, retry: false });
  const vision = useMutation({ mutationFn: (id: string) => extractRagVision(id || undefined), onSettled: refresh, retry: false });
  const schedule = useMutation({ mutationFn: (id?: string) => scheduleRagIndexing(id), onSettled: refresh, retry: false });
  const processing = reindex.isPending || vision.isPending || schedule.isPending;
  const approved = useMutation({ mutationFn: () => saveRagText(material, text), onSuccess: refresh, retry: false });
  return <Dashboard title="Керування AI-помічником" description="Конфігурація можливостей, денний ліміт і стан індексу матеріалів" maxWidth={1240}>
    {protectNavigation && <UnsavedSettingsGuard dirty={dirty} />}
    {[settings, daily, rag].filter(q => q.isError).map((q, i) => <Alert key={i} severity="error">{getApiErrorMessage(q.error)}</Alert>)}
    {settings.isLoading && <LoadingState />}
    <Box sx={{ display: 'grid', alignItems: 'start', gap: 2.5,
      gridTemplateAreas: { xs: '"budget" "settings"', lg: '"settings budget"' },
      gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: 'minmax(0,2fr) minmax(280px,1fr)' } }}>
      {daily.data && <Box sx={{ gridArea: 'budget', minWidth: 0 }}>
        <DashboardSection title="Денний бюджет (UTC)" description="Оновлюється о 00:00 UTC">
          <Box><Typography variant="body2" color="text.secondary">Залишок</Typography>
            <Typography component="p" sx={{ fontSize: 30, fontWeight: 700, lineHeight: 1.2 }}>{money(daily.data.remainingUsd)}</Typography></Box>
          <Stack direction="row" justifyContent="space-between" gap={1} flexWrap="wrap">
            <Typography variant="body2">Використано та зарезервовано</Typography>
            <Typography variant="body2" fontWeight={700}>{daily.data.percentConsumed} %</Typography>
          </Stack>
          <LinearProgress aria-label="Використання денного бюджету" color={daily.data.percentConsumed >= 80 ? 'warning' : 'primary'} variant="determinate" value={daily.data.percentConsumed} sx={{ height: 9, borderRadius: 1 }} />
          <Metrics items={[[ 'Оцінка та резерв', money(daily.data.estimatedCommittedUsd)], ['Ліміт', money(daily.data.budgetUsd)]]} />
          {daily.data.pricing && <Box component="details">
            <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>Готовність тарифів AI</Typography>
            {daily.data.pricing.map(row => <Typography key={row.stage} variant="body2">
              {pricingStages[row.stage]} · {row.model || 'Модель не задано'} · {readinessLabels[row.status]}{row.version ? ` (${row.version})` : ''}
            </Typography>)}
          </Box>}
          {daily.data.exhausted && <Alert severity="warning">Нові платні виклики заблоковані: денний бюджет вичерпано.</Alert>}
          <Typography variant="caption" color="text.secondary">Оцінка застосунку включає резерви незавершених викликів. Рахунок провайдера обліковується окремо.</Typography>
        </DashboardSection>
      </Box>}
    {draft && <Card variant="outlined" sx={{ ...panelStyle, gridArea: 'settings', p: 0 }}><CardContent sx={{ p: { xs: 2, sm: 2.5 } }}><Stack component="form" gap={2} onSubmit={e => { e.preventDefault(); if (invalidGroup >= 0) setTab(invalidGroup); else if (dirty && !save.isPending) save.mutate(draft); }}>
      <Typography variant="h6" component="h2">Налаштування</Typography>
      {save.isError && <Alert severity="error">{getApiErrorMessage(save.error)}</Alert>}{save.isSuccess && <Alert severity="success">Налаштування збережено.</Alert>}
      {invalidGroup >= 0 && <Alert severity="warning">Перевір розділ «{groups[invalidGroup].label}».</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} gap={1.5}>{dirty && <Typography role="status" color="warning.main">Є незбережені зміни.</Typography>}
      <Button type="submit" variant="contained" disabled={save.isPending || !dirty}>{save.isPending ? 'Зберігаємо…' : 'Зберегти налаштування'}</Button></Stack>
      <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label="Розділи налаштувань AI">
        {groups.map((group, index) => <Tab key={group.label} id={`ai-settings-tab-${index}`} aria-controls="ai-settings-panel" label={group.label} />)}
      </Tabs>
      <Typography variant="body2">{groups[tab].help}</Typography>
      <Box role="tabpanel" id="ai-settings-panel" aria-labelledby={`ai-settings-tab-${tab}`} sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'repeat(2,minmax(0,1fr))' }, gap: 2 }}>
        {groups[tab].keys.map(key => typeof draft[key] === 'boolean'
          ? <Stack key={key}><FormControlLabel label={labels[key as Exclude<keyof AssistantSettings, 'spending'>]} control={<Switch checked={Boolean(draft[key])} disabled={save.isPending} slotProps={{ input: { 'aria-describedby': toggleDescriptions[key] ? `assistant-setting-${key}` : undefined } }} onChange={e => setDraft({ ...draft, [key]: e.target.checked })} />} />{toggleDescriptions[key] && <Typography id={`assistant-setting-${key}`} variant="body2" color="text.secondary">{toggleDescriptions[key]}</Typography>}</Stack>
          : <TextField key={key} label={labels[key as Exclude<keyof AssistantSettings, 'spending'>]} type={typeof draft[key] === 'number' ? 'number' : 'text'} value={Number.isNaN(draft[key]) ? '' : draft[key]} disabled={save.isPending} error={!!fieldError(key, draft)} helperText={fieldError(key, draft) ?? (limits[key] ? `Діапазон ${limits[key]?.join('–')}` : 'До 100 символів.')} inputProps={{ step: fractional.has(key) ? 'any' : 1 }} onChange={e => setDraft({ ...draft, [key]: typeof draft[key] === 'number' ? (e.target.value === '' ? Number.NaN : Number(e.target.value)) : e.target.value })} />)}
      </Box>
    </Stack></CardContent></Card>}
    </Box>
    <DashboardSection title="Індекс RAG" description="Стан матеріалів та адміністративні дії">
    <Button sx={{ alignSelf: 'flex-start' }} aria-expanded={showIndexAnalysis} onClick={() => setShowIndexAnalysis(value => !value)}>
      {showIndexAnalysis ? 'Згорнути аналіз індексації' : 'Показати витрати та повторне використання за 30 днів'}
    </Button>
    {showIndexAnalysis && <RagObservationSummary />}
    <Button onClick={refresh} sx={{ alignSelf: 'flex-start' }}>Оновити</Button>
    <Typography variant="body2">Нові та змінені матеріали індексуються автоматично, коли RAG увімкнений. Нове OCR для зображень запускається окремою платною дією. Публічного помічника можна залишити вимкненим. Вимкнення RAG зупиняє індексацію.</Typography>
    <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={processing || approved.isPending || !draft?.ragEnabled} onClick={() => schedule.mutate(undefined)}>Індексувати відсутні / повторити невдалі</Button>
    {schedule.isSuccess && <Alert severity="info">Матеріали очікують індексації. Обробка послідовна та обмежена денним бюджетом.</Alert>}
    {schedule.isError && <Alert severity="error">{getApiErrorMessage(schedule.error)}</Alert>}
    {rag.data && <Stack gap={2}>
      <Metrics items={[[ 'Індексовані матеріали', rag.data.indexedMaterials, `З ${count(rag.data.totalMaterials)} матеріалів`],
        ['Фрагменти', rag.data.totalChunks], ['Очікують', rag.data.pendingMaterials], ['Помилки', rag.data.failedMaterials]]} />
      <Stack direction="row" gap={1.5} flexWrap="wrap" sx={{ py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        <Typography variant="body2">Потребують тексту: {rag.data.needsTextMaterials}</Typography>
        <Typography variant="body2">На перевірку: {rag.data.needsReviewMaterials}</Typography>
        <Typography variant="body2">Відкладено: {rag.data.materials.filter(r => r.status === 'Pending' && (r.extractionError === 'DailyBudget' || r.extractionError === 'Disabled')).length}</Typography>
        <Typography variant="body2">Індексуються зараз: {rag.data.materials.filter(r => r.status === 'Indexing').length}</Typography>
      </Stack>
      <Typography>Остання індексація: {rag.data.lastIndexingTime ? new Date(rag.data.lastIndexingTime).toLocaleString('uk-UA') : '—'} · Остання повна переіндексація: {rag.data.lastFullReindex ? new Date(rag.data.lastFullReindex).toLocaleString('uk-UA') : '—'}</Typography>
      {rag.data.accounting && <AiAccountingSummary totals={rag.data.accounting} />}
      <Typography>Embeddings: {rag.data.embedding?.calls ?? 0} викликів · {rag.data.embedding?.tokens ?? 0} токенів · {money(rag.data.embedding?.costUsd ?? 0)}</Typography>
      <Box component="details" sx={{ minWidth: 0 }}><Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>Розподіл за типом файлу</Typography><Box sx={{ overflowX: 'auto' }}><Table size="small"><TableHead><TableRow>{['Файл', 'Усього', 'Нативний текст', 'Індексовані', 'Потрібен текст', 'На перевірку', 'Помилки', 'Очікують'].map(x => <TableCell key={x}>{x}</TableCell>)}</TableRow></TableHead><TableBody>{rag.data.distribution.map(row => <TableRow key={row.fileType}><TableCell>{row.fileType || 'Без розширення'}</TableCell>{[row.total, row.nativeExtracted, row.indexed, row.needsText, row.needsReview, row.failed, row.pending].map((n, i) => <TableCell key={i}>{n}</TableCell>)}</TableRow>)}</TableBody></Table></Box></Box>
      <Typography component="h3" variant="subtitle1" fontWeight={700}>Обслуговування індексу</Typography>
      <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={processing || approved.isPending || !draft?.ragEnabled} onClick={() => setConfirmation(true)}>{reindex.isPending ? 'Індексуємо…' : 'Переіндексувати RAG без OCR'}</Button>
      <Typography>Кандидатів для платного OCR: {rag.data.visionCandidates}. Фактична придатність перевіряється перед викликом. PDF: до 5 сторінок; файли: до 10 МБ; Office: до 5 вбудованих зображень. Великі або непідтримувані джерела потребують ручного тексту.</Typography>
      <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={processing || approved.isPending || !rag.data.visionCandidates || !draft?.ragEnabled} onClick={() => setVisionConfirmation('')}>{vision.isPending ? 'Розпізнаємо…' : 'Розпізнати матеріали, що потребують тексту'}</Button>
      {processing && <><LinearProgress /><Typography>Результати оновлюються під час обробки. Повторний запуск використовує збережений текст та embeddings.</Typography></>}
      <Typography variant="body2">OCR лише переписує вміст. Придатний текст індексується автоматично. Перевір формули та за потреби збережи виправлений текст — він матиме пріоритет.</Typography>
      <Typography component="h3" variant="subtitle1" fontWeight={700}>Перевірений текст матеріалу</Typography>
      <TextField select label="Матеріал для перевіреного тексту" disabled={processing || approved.isPending} value={material} onChange={e => { setMaterial(e.target.value); setText(''); setHydratedMaterial(''); }}><MenuItem value="">Оберіть матеріал</MenuItem>{rag.data.materials.map(r => <MenuItem key={r.materialId} value={r.materialId}>{r.title} · {r.accountingReview ? 'Потрібна перевірка витрат' : r.status}</MenuItem>)}</TextField>
      {extraction.isLoading && <LoadingState />}
      {extraction.isError && <Alert severity="error">{getApiErrorMessage(extraction.error)}</Alert>}
      {extraction.data && <Typography>Спосіб: {extraction.data.extractionMethod || '—'} · Статус: {extraction.data.extractionStatus || '—'} · Час: {extraction.data.extractedAt ? new Date(extraction.data.extractedAt).toLocaleString('uk-UA') : '—'}{extraction.data.extractionError ? ` · Помилка: ${extraction.data.extractionError}` : ''}</Typography>}
      {material && <Button component="a" href={`/admin/documents/${material}`} target="_blank" rel="noopener noreferrer">Переглянути матеріал</Button>}
      {material && <Typography>Стан індексації: {rag.data.materials.find(r => r.materialId === material)?.status || 'Pending'}</Typography>}
      <Button disabled={!rag.data.materials.find(r => r.materialId === material)?.visionEligible || processing || approved.isPending || !draft?.ragEnabled} onClick={() => setVisionConfirmation(material)}>Розпізнати вибраний матеріал</Button>
      {rag.data.materials.find(r => r.materialId === material)?.accountingReview && <Alert severity="warning">
        Попередня операція могла бути оплачена. Автоматичну індексацію призупинено. Повторний запуск може створити нові витрати.
      </Alert>}
      <Button disabled={!material || processing || approved.isPending || !draft?.ragEnabled || rag.data.materials.find(r => r.materialId === material)?.status === 'Indexing'} onClick={() => schedule.mutate(material)}>Повторити індексацію</Button>
      <Button disabled={!material || extraction.isFetching || approved.isPending || processing} onClick={() => { if (extraction.data) { setText(extraction.data.text); setHydratedMaterial(material); } }}>Завантажити збережений текст</Button>
      {extraction.data?.pricingAttempts?.some(attempt => attempt.pricingResultJson) && <Stack spacing={1}>
        <Typography variant="body2">Останні платні операції з матеріалом</Typography>
        {extraction.data.pricingAttempts.filter(attempt => attempt.pricingResultJson).map(attempt =>
          <Box key={attempt.id}>
            <Typography variant="caption">{pricingStages[attempt.operation]} · {new Date(attempt.startedAt).toLocaleString('uk-UA')}</Typography>
            <AiOperationPricing row={attempt} />
          </Box>)}
      </Stack>}
      {extraction.data?.approvedText && extraction.data.extractedText && <Button disabled={approved.isPending || processing} onClick={() => setText(extraction.data!.extractedText!)}>Завантажити початковий текст ({extraction.data.originalExtractionMethod})</Button>}
      <TextField multiline minRows={6} label="Перевірений текст" value={text} disabled={approved.isPending || processing || extraction.isLoading} onChange={e => setText(e.target.value)} />
      <Button disabled={!material || !text.trim() || approved.isPending || processing || extraction.isLoading} onClick={() => approved.mutate()}>{approved.isPending ? 'Зберігаємо та індексуємо…' : 'Зберегти текст та індексувати'}</Button>
    </Stack>}
    </DashboardSection>
    {vision.isError && <Alert severity="error">{getApiErrorMessage(vision.error)}</Alert>}
    <DashboardSection title="Керування бюджетами AI">
      <Button onClick={() => setShowBudgets(value => !value)} aria-expanded={showBudgets}>
        {showBudgets ? 'Згорнути бюджети' : 'Відкрити бюджети та резерви'}
      </Button>
      {showBudgets && draft && <AiBudgetPanel settings={draft.spending}
        onChange={spending => setDraft(current => current && ({ ...current, spending }))}
        saving={save.isPending} changed={draft.spending !== saved?.spending}
        onSave={() => save.mutate(draft)} />}
    </DashboardSection>
    <Dialog open={visionConfirmation !== null} onClose={() => setVisionConfirmation(null)}><DialogTitle>Запустити платне розпізнавання?</DialogTitle><DialogContent>Матеріалів-кандидатів: {visionConfirmation ? 1 : rag.data?.visionCandidates ?? 0}. Модель: {draft?.visionModel || 'OpenAI:Model'}. Максимальний бюджет на матеріал: {money(draft?.maxRequestCostUsd ?? 0)}. Денний залишок: {money(daily.data?.remainingUsd ?? 0)}. Нативний текст має пріоритет. Збережений OCR не повторюється. Придатний текст індексується автоматично; учитель може перевірити й виправити його.</DialogContent><DialogActions><Button onClick={() => setVisionConfirmation(null)}>Скасувати</Button><Button onClick={() => { const id = visionConfirmation!; setVisionConfirmation(null); vision.mutate(id); }}>Підтвердити платне OCR</Button></DialogActions></Dialog>
    {reindex.isError && <Alert severity="error">{getApiErrorMessage(reindex.error)}</Alert>}{approved.isError && <Alert severity="error">{getApiErrorMessage(approved.error)}</Alert>}
    <Dialog open={confirmation} onClose={() => setConfirmation(false)}><DialogTitle>Переіндексувати матеріали?</DialogTitle><DialogContent>Операція може витратити бюджет embeddings. Використовуються нативний та збережений текст. Для нового OCR скористайтеся окремою дією розпізнавання.</DialogContent><DialogActions><Button onClick={() => setConfirmation(false)}>Скасувати</Button><Button onClick={() => { setConfirmation(false); reindex.mutate(); }}>Підтвердити</Button></DialogActions></Dialog>

  </Dashboard>;
}
