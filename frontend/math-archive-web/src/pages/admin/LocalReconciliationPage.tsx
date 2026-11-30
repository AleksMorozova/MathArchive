import {
  Alert, Box, Button, Checkbox, FormControlLabel, LinearProgress, MenuItem, Stack, Table,
  TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getApiErrorMessage } from '../../api/apiErrors';
import { getTrainerLimits } from '../../api/documentsApi';
import { compareLocalFiles, getReconciliationScope, indexStoredFiles } from '../../api/reconciliationApi';
import { schoolGrades } from '../../constants/grades';
import {
  ancestors, createHasher, detectGrade, gradeLabel, mapLocalFile, resolveGrade, websiteOnly,
  type FileReference, type Grade, type LocalFile, type Mapping, type Result, type Scope
} from './localReconciliation';
import { ReconciliationResults } from './ReconciliationResults';

const scopeLabels: Record<Scope, string> = {
  all: 'Усі вибрані класи', single: 'Один клас', partial: 'Частина добірки'
};
const grades: Grade[] = [...schoolGrades, null];
const gradeValue = (grade: Mapping) => grade === null ? 'general' : String(grade);
const parseGrade = (value: string): Grade => value === 'general' ? null : Number(value) as Grade;
const directoryAttributes = { webkitdirectory: '' };
const nextFrame = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export function LocalReconciliationPage() {
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [selection, setSelection] = useState('');
  const [directorySelection, setDirectorySelection] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, Mapping>>({});
  const [scope, setScope] = useState<Scope>('all');
  const [single, setSingle] = useState<Grade>(5);
  const [complete, setComplete] = useState<Grade[]>([]);
  const [results, setResults] = useState<Result[] | null>(null);
  const [showWebsiteOnly, setShowWebsiteOnly] = useState(false);
  const [progress, setProgress] = useState<{ label: string; done: number; total?: number }>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [folderPage, setFolderPage] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const cachedHashes = useRef(new WeakMap<File, string>());
  const indexCursor = useRef<string | null>(null);
  const limits = useQuery({ queryKey: ['trainer-limits'], queryFn: getTrainerLimits });
  const maximumTrainerSize = limits.data?.maximumFileSize ?? 1024 * 1024;

  useEffect(() => () => operation.current?.abort(), []);

  const mapped = useMemo(() => files.map(local => ({ local, mapping: resolveGrade(local.folder, overrides) })), [files, overrides]);
  const folders = useMemo(() => {
    const counts = new Map<string, { supported: number; unsupported: number; mappings: Set<Mapping> }>();
    for (const { local, mapping } of mapped) {
      for (const path of ancestors(local.folder)) {
        const count = counts.get(path) ?? { supported: 0, unsupported: 0, mappings: new Set<Mapping>() };
        if (local.supported) { count.supported++; count.mappings.add(mapping); }
        else count.unsupported++;
        counts.set(path, count);
      }
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b, 'uk'));
  }, [mapped]);

  const busy = progress !== undefined;
  const supported = mapped.filter(item => item.local.supported);
  const unknown = supported.filter(item => item.mapping === 'unknown').length;
  const excluded = supported.filter(item => item.mapping === 'exclude' ||
    (scope === 'single' && item.mapping !== 'unknown' && item.mapping !== single)).length;
  const scopedGrades = grades.filter(grade => (scope !== 'single' || grade === single) &&
    supported.some(item => item.mapping === grade));
  const candidateCount = supported.length - excluded - unknown;

  function resetResults() {
    setResults(null);
    setComplete([]);
    setError('');
    setNotice('');
  }

  async function selectFiles(input: FileList | null, directory: boolean) {
    if (!input || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setFiles([]);
    setOverrides({});
    setFolderPage(0);
    resetResults();
    const picked = Array.from(input);
    const root = directory ? picked[0]?.webkitRelativePath.split('/')[0] : undefined;
    setSelection(root || (directory && !picked.length ? 'Вибрана папка' : 'Вибрані файли'));
    setDirectorySelection(!!root);
    setScope(root ? 'all' : 'partial');
    setProgress({ label: 'Зчитуємо список файлів', done: 0, total: picked.length });
    try {
      const parsed: LocalFile[] = [];
      for (let start = 0; start < picked.length; start += 200) {
        await nextFrame();
        controller.signal.throwIfAborted();
        parsed.push(...picked.slice(start, start + 200).map((file, index) => mapLocalFile(file, start + index, maximumTrainerSize)));
        setProgress({ label: 'Зчитуємо список файлів', done: parsed.length, total: picked.length });
      }
      setFiles(parsed);
      const detected = root ? detectGrade(root) : 'unknown';
      if (detected !== 'unknown' && parsed.every(file => !file.supported || detectGrade(file.folder) === detected)) {
        setSingle(detected);
        setScope('single');
      }
    } catch {
      if (!controller.signal.aborted) setError('Не вдалося зчитати список файлів.');
      else setNotice('Вибір скасовано.');
    } finally {
      finish();
    }
  }

  function finish() {
    operation.current = null;
    setProgress(undefined);
  }

  async function runComparison() {
    if (operation.current || !supported.length) return;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const reviews: Result[] = [];
    const references: FileReference[] = [];
    const localById = new Map<string, LocalFile>();
    const hashCounts = new Map<string, number>();
    const gradeHashes = new Map<Grade, Set<string>>();
    const blocked = new Set<Grade>();
    let hasher: ReturnType<typeof createHasher> | undefined;
    const confirmed = !directorySelection || scope === 'partial' || unknown ? [] : complete.filter(grade => scopedGrades.includes(grade));
    setResults(null);
    setError('');
    setNotice('');
    setShowWebsiteOnly(confirmed.length > 0);
    setProgress({ label: 'Обчислюємо SHA-256', done: 0, total: candidateCount });
    try {
      let hashed = 0;
      for (const { local, mapping } of supported) {
        signal.throwIfAborted();
        if (mapping === 'exclude' || (scope === 'single' && mapping !== 'unknown' && mapping !== single)) continue;
        if (mapping === 'unknown') {
          reviews.push({ id: local.id, local, grade: 'unknown', status: 'unknown', identical: [], sameName: [] });
          continue;
        }
        try {
          let hash = cachedHashes.current.get(local.file);
          if (!hash) {
            hasher ??= createHasher(signal);
            hash = await hasher.hash(local.file);
            cachedHashes.current.set(local.file, hash);
          }
          references.push({ id: local.id, hash, fileName: local.file.name, size: local.file.size, grade: mapping });
          localById.set(local.id, local);
          hashCounts.set(hash, (hashCounts.get(hash) ?? 0) + 1);
          const hashes = gradeHashes.get(mapping) ?? new Set<string>();
          hashes.add(hash);
          gradeHashes.set(mapping, hashes);
        } catch {
          signal.throwIfAborted();
          blocked.add(mapping);
          reviews.push({ id: local.id, local, grade: mapping, status: 'error', identical: [], sameName: [],
            error: 'Не вдалося прочитати файл або обчислити SHA-256.' });
        }
        hashed++;
        if (hashed % 25 === 0 || hashed === candidateCount) {
          setProgress({ label: 'Обчислюємо SHA-256', done: hashed, total: candidateCount });
          await nextFrame();
        }
      }

      hasher?.dispose();
      hasher = undefined;
      for (let start = 0; start < references.length; start += 100) {
        const batch = references.slice(start, start + 100);
        setProgress({ label: 'Зіставляємо матеріали сайту', done: start, total: references.length });
        try {
          const byId = new Map((await compareLocalFiles(batch, signal)).map(result => [result.id, result]));
          for (const reference of batch) {
            const match = byId.get(reference.id);
            const local = localById.get(reference.id)!;
            if (!match) {
              blocked.add(reference.grade);
              reviews.push({ id: reference.id, grade: reference.grade, local, status: 'error', identical: [], sameName: [],
                error: 'Сайт не повернув результат.' });
              continue;
            }
            reviews.push({ ...match, grade: reference.grade, local, hash: reference.hash,
              duplicate: match.identical.length > 1 || (hashCounts.get(reference.hash) ?? 0) > 1 });
          }
        } catch (cause) {
          signal.throwIfAborted();
          for (const reference of batch) {
            blocked.add(reference.grade);
            reviews.push({ id: reference.id, grade: reference.grade, local: localById.get(reference.id),
              status: 'error', identical: [], sameName: [], error: getApiErrorMessage(cause, 'Не вдалося порівняти файл із сайтом.') });
          }
        }
      }
      const checkedGrades = confirmed.filter(grade => !blocked.has(grade));
      if (checkedGrades.length) {
        setProgress({ label: 'Перевіряємо повні добірки', done: 0 });
        const materials = await getReconciliationScope(checkedGrades, signal);
        reviews.push(...websiteOnly(materials, checkedGrades, gradeHashes, blocked));
      }
      setResults(reviews);
      if (blocked.size) setNotice('Деякі файли не перевірено. Повторіть звірку після усунення помилок.');
    } catch (cause) {
      if (reviews.length) setResults(reviews);
      if (signal.aborted) setNotice('Звірку скасовано. Нижче показано вже отримані результати.');
      else setError(getApiErrorMessage(cause, 'Не вдалося завершити звірку.'));
    } finally {
      hasher?.dispose();
      finish();
    }
  }

  async function backfill() {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setResults(null);
    setError('');
    setNotice('');
    let checked = 0;
    let indexed = 0;
    let failed = 0;
    try {
      do {
        setProgress({ label: 'Обчислюємо хеші матеріалів сайту', done: checked });
        const batch = await indexStoredFiles(indexCursor.current, controller.signal);
        indexCursor.current = batch.cursor;
        checked += batch.checked;
        indexed += batch.indexed;
        failed += batch.failed;
      } while (indexCursor.current);
      setNotice('Додано хешів: ' + indexed + '. Не вдалося прочитати: ' + failed + '.');
    } catch (cause) {
      if (controller.signal.aborted) setNotice('Обчислення призупинено. Збережені хеші залишаться.');
      else setError(getApiErrorMessage(cause, 'Не вдалося завершити обчислення хешів сайту.'));
    } finally {
      finish();
    }
  }

  function setFolderMapping(path: string, value: string) {
    resetResults();
    setOverrides(current => {
      const next = { ...current };
      if (value === 'auto') delete next[path];
      else next[path] = value === 'unknown' || value === 'exclude' ? value : parseGrade(value);
      return next;
    });
  }

  return <Stack gap={2}>
    <Typography variant="h4" component="h1">Звірка з комп’ютером</Typography>
    <Typography>Виберіть папку з класами, окрему папку класу або файли. Для звірки сайт отримує назву, розмір, клас і SHA-256 файлу. Шлях до папки та вміст файлу залишаються в браузері.</Typography>
    <Stack direction={{ xs: 'column', md: 'row' }} gap={1} alignItems={{ md: 'flex-start' }}>
      <Button variant="contained" disabled={busy || limits.isLoading} onClick={() => folderInput.current?.click()}>
        Вибрати папку
      </Button>
      <input hidden ref={folderInput} aria-label="Локальна папка" type="file" multiple {...directoryAttributes} onChange={event => {
        void selectFiles(event.currentTarget.files, true);
        event.currentTarget.value = '';
      }} />
      <Button variant="outlined" disabled={busy || limits.isLoading} onClick={() => filesInput.current?.click()}>
        Вибрати окремі файли
      </Button>
      <input hidden ref={filesInput} aria-label="Локальні файли" type="file" multiple onChange={event => {
        void selectFiles(event.currentTarget.files, false);
        event.currentTarget.value = '';
      }} />
      <Button variant="outlined" disabled={busy} onClick={() => void backfill()}>Обчислити відсутні хеші сайту</Button>
    </Stack>
    {progress && <Stack gap={1} role="status">
      <Typography>{progress.label} · {progress.done}{progress.total !== undefined && ' / ' + progress.total}</Typography>
      <LinearProgress aria-label={progress.label} variant={progress.total ? 'determinate' : 'indeterminate'} value={progress.total ? progress.done / progress.total * 100 : undefined} />
      <Button onClick={() => operation.current?.abort()} sx={{ alignSelf: 'flex-start' }}>Скасувати</Button>
    </Stack>}
    {notice && <Alert severity="info">{notice}</Alert>}
    {error && <Alert severity="error">{error}</Alert>}
    {selection && <Typography variant="h6">{selection} · {files.length} файлів</Typography>}
    {selection && !files.length && !busy && <Alert severity="info">У вибраній папці немає файлів. Порожні підпапки браузер не передає.</Alert>}
    {files.length > 0 && <>
      <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
        <TextField select label="Обсяг звірки" value={scope} disabled={busy} onChange={event => {
          setScope(event.target.value as Scope); resetResults();
        }}>
          {(Object.keys(scopeLabels) as Scope[]).map(value => <MenuItem key={value} value={value}>{scopeLabels[value]}</MenuItem>)}
        </TextField>
        {scope === 'single' && <TextField select label="Клас для звірки" value={gradeValue(single)} disabled={busy} onChange={event => {
          setSingle(parseGrade(event.target.value)); resetResults();
        }}>{grades.map(grade => <MenuItem key={gradeValue(grade)} value={gradeValue(grade)}>{gradeLabel(grade)}</MenuItem>)}</TextField>}
      </Stack>
      <Typography>До звірки: {candidateCount} · Без класу: {unknown} · Виключено: {excluded} · Непідтримувані: {files.length - supported.length}</Typography>
      {scopedGrades.length > 0 && <Typography color="text.secondary">{scopedGrades.map(grade => gradeLabel(grade) + ': ' +
        supported.filter(item => item.mapping === grade).length).join(' · ')}</Typography>}
      <TableContainer tabIndex={0} role="region" aria-label="Папки"><Table size="small" aria-label="Відповідність папок і класів">
        <TableHead><TableRow><TableCell>Папка</TableCell><TableCell>Визначений клас</TableCell>
          <TableCell>Підтримувані</TableCell><TableCell>Інші</TableCell><TableCell>Налаштування</TableCell></TableRow></TableHead>
        <TableBody>{folders.slice(folderPage * 20, folderPage * 20 + 20).map(([path, count]) => <TableRow key={path}>
          <TableCell sx={{ overflowWrap: 'anywhere' }}>{path || 'Вибрані файли'}</TableCell>
          <TableCell>{[...count.mappings].map(mapping => mapping === 'exclude' ? 'Виключено' : gradeLabel(mapping)).join(', ') || '—'}</TableCell>
          <TableCell>{count.supported}</TableCell><TableCell>{count.unsupported}</TableCell>
          <TableCell><TextField select size="small" label="Призначення папки" disabled={busy || !count.supported}
            value={Object.hasOwn(overrides, path) ? gradeValue(overrides[path]) : 'auto'} onChange={event => setFolderMapping(path, event.target.value)}>
            <MenuItem value="auto">Автоматично / успадкувати</MenuItem>
            <MenuItem value="unknown">Клас не визначено</MenuItem>
            {grades.map(grade => <MenuItem key={gradeValue(grade)} value={gradeValue(grade)}>{gradeLabel(grade)}</MenuItem>)}
            <MenuItem value="exclude">Виключити папку</MenuItem>
          </TextField></TableCell>
        </TableRow>)}</TableBody>
      </Table></TableContainer>
      {folders.length > 20 && <Stack direction="row" alignItems="center" gap={1}>
        <Button disabled={folderPage === 0} onClick={() => setFolderPage(page => page - 1)}>Попередні папки</Button>
        <Typography>{folderPage + 1} / {Math.ceil(folders.length / 20)}</Typography>
        <Button disabled={(folderPage + 1) * 20 >= folders.length} onClick={() => setFolderPage(page => page + 1)}>Наступні папки</Button>
      </Stack>}
      <SelectionFiles files={files.filter(file => file.supported)} label="Підтримувані файли" />
      <SelectionFiles files={files.filter(file => !file.supported)} label="Непідтримувані файли" />
      {scope === 'partial' || !directorySelection ? <Alert severity="info">Звіряємо лише вибрані файли. Інші матеріали сайту можуть бути в інших папках комп’ютера.</Alert>
        : scopedGrades.length > 0 && <Stack>
          <Typography>Для яких класів вибрано повну локальну добірку?</Typography>
          {unknown > 0 && <Typography color="text.secondary">Спершу призначте клас невизначеним папкам або виключіть їх.</Typography>}
          {scopedGrades.map(grade => <FormControlLabel key={gradeValue(grade)}
            label={gradeLabel(grade) + ' — вибрано повну добірку'}
            control={<Checkbox disabled={busy || unknown > 0} checked={complete.includes(grade)} onChange={(_, checked) => {
              setResults(null);
              setComplete(current => checked ? [...current, grade] : current.filter(item => item !== grade));
            }} />} />)}
        </Stack>}
      <Button variant="contained" disabled={busy || (!candidateCount && !unknown)} onClick={() => void runComparison()} sx={{ alignSelf: 'flex-start' }}>
        {results ? 'Повторити звірку' : 'Почати звірку'}
      </Button>
    </>}
    {results?.some(row => row.incomplete) && <Alert severity="info">
      Для частини матеріалів сайту відсутні хеші. Обчисліть їх кнопкою вище та повторіть звірку.
    </Alert>}
    {results && <ReconciliationResults results={results} total={files.length} showWebsiteOnly={showWebsiteOnly}
      maximumTrainerSize={maximumTrainerSize} onModified={() => void runComparison()} />}
  </Stack>;
}

function SelectionFiles({ files, label }: { files: LocalFile[]; label: string }) {
  const [limit, setLimit] = useState(50);
  if (!files.length) return null;
  return <Box component="details">
    <Typography component="summary">{label} ({files.length})</Typography>
    <Box component="ul" sx={{ maxHeight: 220, overflow: 'auto', overflowWrap: 'anywhere' }}>
      {files.slice(0, limit).map(({ id, file, folder }) => <li key={id}>{folder ? folder + '/' : ''}{file.name}</li>)}
    </Box>
    {limit < files.length && <Button onClick={() => setLimit(current => current + 50)}>Показати ще файли</Button>}
  </Box>;
}
