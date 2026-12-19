import {
  Alert, Button, Card, Checkbox, Chip, Dialog, DialogContent, MenuItem, Stack, Table, TableBody,
  TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField, Typography
} from '@mui/material';
import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getApiErrorMessage } from '../../api/apiErrors';
import { downloadMissingArchive } from '../../api/reconciliationApi';
import { downloadDocument } from '../../api/documentsApi';
import { formatFileSize } from '../../utils/format';
import { DocumentFormPage } from './DocumentFormPage';
import { ReconciliationUploadDialog } from './ReconciliationUploadDialog';
import { gradeLabel, isInGrade, statusLabels, type Grade, type Material, type Result } from './localReconciliation';

type Filter = Result['status'] | 'all' | 'duplicate' | 'attention';
const attention = (row: Result) => row.status === 'review' || row.status === 'unknown' || row.status === 'error' || row.incomplete;
const includes = (row: Result, filter: Filter) => filter === 'all'
  || (filter === 'duplicate' ? !!row.duplicate : filter === 'attention' ? attention(row) : row.status === filter);
const summary: [Filter, string][] = [
  ['matched', 'Збігаються'], ['missing', statusLabels.missing], ['websiteOnly', statusLabels.websiteOnly], ['updated', 'Можливо, оновлені'],
  ['otherGrade', 'Інший клас'], ['duplicate', 'Дублікати'], ['attention', 'Потребують перевірки']
];
const nameOf = (row: Result) => row.local?.file.name ?? row.website?.fileName ?? '';
const sizeOf = (row: Result) => row.local?.file.size ?? row.website?.size ?? 0;
const materialGrades = (material: Material) => material.trainerGrades.length
  ? material.trainerGrades.map(grade => grade + ' клас').join(', ') : gradeLabel(material.grade);

const gradeOrder = (grade: Result['grade']) => typeof grade === 'number' ? grade : grade === null ? 12 : 13;

export function ReconciliationResults({ results, inventory, grades, reverseAvailable, maximumTrainerSize, onModified }: {
  results: Result[]; inventory: Material[] | null; grades: Grade[]; reverseAvailable: boolean;
  maximumTrainerSize: number; onModified: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [grade, setGrade] = useState<Result['grade'] | 'all'>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('name');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedWebsite, setSelectedWebsite] = useState<string[]>([]);
  const [upload, setUpload] = useState<Result[]>();
  const [editing, setEditing] = useState<{ material: Material; file?: File; hash?: string }>();
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState<string>();
  const gradeRows = useMemo(() => {
    const groups = new Map<Result['grade'], Result[]>();
    for (const grade of grades) groups.set(grade, []);
    for (const result of results) {
      const group = groups.get(result.grade) ?? [];
      group.push(result);
      groups.set(result.grade, group);
    }
    return [...groups].sort(([a], [b]) => gradeOrder(a) - gradeOrder(b));
  }, [results, grades]);
  const visible = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('uk');
    return results.filter(row => includes(row, filter) && (grade === 'all' || row.grade === grade) &&
      (!needle || [nameOf(row), row.local?.folder, row.website?.title, ...row.identical.map(item => item.title),
        ...row.sameName.map(item => item.title)].some(value => value?.toLocaleLowerCase('uk').includes(needle))))
      .sort((a, b) => (filter === 'websiteOnly' ? gradeOrder(a.grade) - gradeOrder(b.grade) : 0) ||
        (sort === 'size' ? sizeOf(b) - sizeOf(a)
        : sort === 'status' ? statusLabels[a.status].localeCompare(statusLabels[b.status], 'uk')
          : nameOf(a).localeCompare(nameOf(b), 'uk')));
  }, [results, filter, grade, search, sort]);

  function applyFilter(next: Filter, nextGrade: typeof grade = 'all') {
    setFilter(next); setGrade(nextGrade); setPage(0);
  }

  async function download(material: Material) {
    setDownloading(material.id);
    setDownloadError('');
    try { await downloadDocument(material.id, true); }
    catch (error) { setDownloadError(getApiErrorMessage(error, 'Не вдалося завантажити файл сайту.')); }
    finally { setDownloading(undefined); }
  }

  async function archive(ids: string[]) {
    setDownloading('archive');
    setDownloadError('');
    try { await downloadMissingArchive(ids); }
    catch (error) { setDownloadError(getApiErrorMessage(error, 'Не вдалося завантажити ZIP.')); }
    finally { setDownloading(undefined); }
  }

  function materialActions(material: Material, row: Result) {
    const canReplace = row.status === 'updated' && row.grade !== 'unknown' && isInGrade(material, row.grade)
      && row.sameName.some(candidate => candidate.id === material.id) && row.local;
    return <Stack key={material.id} gap={0.5}>
      <Typography variant="body2">{material.title} · {materialGrades(material)}{material.isActive === false && ' · Прихований матеріал'}</Typography>
      <Stack direction="row" flexWrap="wrap">
        <Button size="small" component={Link} to={'/admin/documents/' + material.id} target="_blank" rel="noopener">Відкрити</Button>
        <Button size="small" disabled={!!downloading} onClick={() => void download(material)}>Файл із сайту</Button>
        <Button size="small" onClick={() => setEditing({ material })}>Редагувати</Button>
        {canReplace && <Button size="small" onClick={() => setEditing({ material, file: row.local?.file, hash: row.hash })}>Замінити файл</Button>}
      </Stack>
    </Stack>;
  }

  const websiteIds = results.filter(row => row.status === 'websiteOnly').map(row => row.website!.id);
  const currentRows = visible.slice(page * pageSize, (page + 1) * pageSize);
  const currentMissing = currentRows.filter(row => row.status === 'missing').map(row => row.id);
  const currentWebsite = currentRows.filter(row => row.status === 'websiteOnly').map(row => row.id);
  const zipMode = filter === 'websiteOnly';
  const selectable = zipMode ? currentWebsite : currentMissing;
  const selection = zipMode ? selectedWebsite : selected;
  const setSelection = zipMode ? setSelectedWebsite : setSelected;
  const gradeValue = (value: typeof grade) => value === null ? 'general' : String(value);
  return <Stack gap={2}>
    <Typography variant="h5" component="h2">Результати звірки</Typography>
    <Stack direction="row" flexWrap="wrap" gap={1}>
      <Card variant="outlined"><Button sx={{ minHeight: 58 }} onClick={() => applyFilter('all')}>Усього на комп’ютері · {results.filter(row => row.local).length}</Button></Card>
      <Card variant="outlined"><Typography sx={{ px: 2, py: 2 }}>Усього на сайті · {inventory?.length ?? '—'}</Typography></Card>
      {summary.map(([value, label]) => <Card key={value} variant="outlined"><Button sx={{ minHeight: 58 }} variant={value === 'missing' || value === 'websiteOnly' ? 'contained' : 'text'}
        aria-pressed={filter === value && grade === 'all'} onClick={() => applyFilter(value)}>{label} · {value === 'websiteOnly' && !reverseAvailable ? '—' : results.filter(row => includes(row, value)).length}</Button></Card>)}
    </Stack>
    <TableContainer tabIndex={0} role="region" aria-label="Підсумки"><Table size="small" aria-label="Підсумки за класами">
      <TableHead><TableRow><TableCell>Клас</TableCell><TableCell>На комп’ютері</TableCell><TableCell>На сайті</TableCell>
        {[summary[0], summary[1], summary[2], summary[6]].map(([value, label]) => <TableCell key={value}>{label}</TableCell>)}
      </TableRow></TableHead>
      <TableBody>{gradeRows.map(([value, rows]) => <TableRow key={gradeValue(value)}>
        <TableCell><Button size="small" onClick={() => applyFilter('all', value)}>{gradeLabel(value)}</Button></TableCell>
        <TableCell>{rows.filter(row => row.local).length}</TableCell>
        <TableCell>{inventory && value !== 'unknown' ? inventory.filter(material => isInGrade(material, value)).length : value === 'unknown' ? 0 : '—'}</TableCell>
        {(['matched', 'missing', 'websiteOnly', 'attention'] as const).map(status =>
          <TableCell key={status}><Button size="small" aria-label={gradeLabel(value) + ' — ' + (status === 'attention' ? 'потребують перевірки' : statusLabels[status])}
            onClick={() => applyFilter(status, value)}>{status === 'websiteOnly' && !reverseAvailable ? '—' : rows.filter(row => includes(row, status)).length}</Button></TableCell>)}
      </TableRow>)}</TableBody>
    </Table></TableContainer>
    <Stack direction={{ xs: 'column', md: 'row' }} gap={1}>
      <TextField size="small" label="Пошук за назвою або папкою" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      <TextField select size="small" label="Статус" value={filter} onChange={event => applyFilter(event.target.value as Filter, grade)}>
        <MenuItem value="all">Усі статуси</MenuItem>
        {Object.entries(statusLabels).filter(([value]) => value !== 'unknown')
          .map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
        <MenuItem value="duplicate">Дублікати</MenuItem><MenuItem value="attention">Усе, що потребує уваги</MenuItem>
      </TextField>
      <TextField select size="small" label="Клас" value={gradeValue(grade)} onChange={event =>
        applyFilter(filter, gradeRows.find(([value]) => gradeValue(value) === event.target.value)?.[0] ??
          (event.target.value === 'general' ? null : 'all'))}>
        <MenuItem value="all">Усі класи</MenuItem>
        {gradeRows.map(([value]) => <MenuItem key={gradeValue(value)} value={gradeValue(value)}>{gradeLabel(value)}</MenuItem>)}
      </TextField>
      <TextField select size="small" label="Сортування" value={sort} onChange={event => { setSort(event.target.value); setPage(0); }}>
        <MenuItem value="name">За назвою</MenuItem><MenuItem value="size">За розміром</MenuItem><MenuItem value="status">За статусом</MenuItem>
      </TextField>
    </Stack>
    {downloadError && <Alert severity="error">{downloadError}</Alert>}
    {zipMode && websiteIds.length > 0 && <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
      <Button variant="contained" disabled={!!downloading || !selectedWebsite.length} onClick={() => void archive(selectedWebsite)}>Завантажити вибране ZIP ({selectedWebsite.length})</Button>
      <Button variant="outlined" disabled={!!downloading} onClick={() => void archive(websiteIds)}>Завантажити все ZIP ({websiteIds.length})</Button>
    </Stack>}
    {!zipMode && selected.length > 0 && <Button variant="contained" onClick={() => setUpload(results.filter(row => selected.includes(row.id)))}
      sx={{ alignSelf: 'flex-start' }}>Переглянути вибрані файли ({selected.length})</Button>}
    <TableContainer tabIndex={0} role="region" aria-label="Результати"><Table size="small" aria-label="Детальні результати звірки">
      <TableHead><TableRow><TableCell padding="checkbox">{selectable.length > 0 && <Checkbox
        slotProps={{ input: { 'aria-label': zipMode ? 'Вибрати матеріали сайту на цій сторінці' : 'Вибрати незавантажені файли на цій сторінці' } }}
        checked={selectable.every(id => selection.includes(id))}
        indeterminate={selectable.some(id => selection.includes(id)) && !selectable.every(id => selection.includes(id))}
        onChange={(_, checked) => setSelection(ids => checked ? [...new Set([...ids, ...selectable])] : ids.filter(id => !selectable.includes(id)))} />}</TableCell>
        <TableCell>Файл і папка</TableCell><TableCell>Клас добірки</TableCell><TableCell>Розмір</TableCell><TableCell>Статус</TableCell>
        <TableCell>Матеріали сайту</TableCell>
      </TableRow></TableHead>
      <TableBody>{currentRows.map((row, index) => <Fragment key={row.id}>
        {zipMode && (index === 0 || currentRows[index - 1].grade !== row.grade) &&
          <TableRow><TableCell colSpan={6} sx={{ fontWeight: 'bold' }}>{gradeLabel(row.grade)}</TableCell></TableRow>}
        <TableRow>
        <TableCell padding="checkbox">{selectable.includes(row.id) && <Checkbox checked={selection.includes(row.id)}
          slotProps={{ input: { 'aria-label': 'Вибрати ' + nameOf(row) } }}
          onChange={(_, checked) => setSelection(ids => checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />}</TableCell>
        <TableCell sx={{ overflowWrap: 'anywhere', minWidth: 140 }}>{nameOf(row)}
          {row.website && <Typography variant="caption" display="block">{new Date(row.website.createdAt).toLocaleDateString('uk-UA')}</Typography>}
          {row.local?.folder && <Typography variant="caption" display="block">{row.local.folder}</Typography>}</TableCell>
        <TableCell>{gradeLabel(row.grade)}</TableCell><TableCell>{formatFileSize(sizeOf(row))}</TableCell>
        <TableCell><Stack gap={0.5} alignItems="flex-start">
          <Chip size="small" label={statusLabels[row.status]} color={row.status === 'missing' ? 'warning' : row.status === 'matched' ? 'success' : 'default'} />
          {row.grade === 'unknown' && <Chip size="small" label="Клас не визначено" variant="outlined" />}
          {row.duplicate && <Chip size="small" label="Дублікат" variant="outlined" />}
          {row.incomplete && <Typography variant="caption">Для можливих збігів бракує хешів сайту.</Typography>}
          {row.error && <Typography variant="caption">{row.error}</Typography>}
        </Stack></TableCell>
        <TableCell sx={{ minWidth: 180 }}>
          {row.status === 'missing' && <Button onClick={() => setUpload([row])}>Завантажити на сайт</Button>}
          {row.website && materialActions(row.website, row)}
          {row.identical.length > 0 && <Typography variant="caption">Однаковий вміст</Typography>}
          {row.identical.map(material => materialActions(material, row))}
          {row.sameName.length > 0 && <Typography variant="caption">Така сама назва файлу</Typography>}
          {row.sameName.map(material => materialActions(material, row))}
        </TableCell>
      </TableRow></Fragment>)}</TableBody>
    </Table></TableContainer>
    {!visible.length && <Typography>За цими фільтрами результатів немає.</Typography>}
    <TablePagination component="div" count={visible.length} page={page} rowsPerPage={pageSize} rowsPerPageOptions={[20, 50, 100]}
      onPageChange={(_, value) => setPage(value)} onRowsPerPageChange={event => { setPageSize(Number(event.target.value)); setPage(0); }}
      labelRowsPerPage="Рядків на сторінці" labelDisplayedRows={({from, to, count}) => from + '–' + to + ' з ' + count}
      getItemAriaLabel={type => type === 'next' ? 'Наступна сторінка' : 'Попередня сторінка'} />
    {upload && <ReconciliationUploadDialog rows={upload} maximumTrainerSize={maximumTrainerSize}
      onClose={changed => { setUpload(undefined); if (changed) onModified(); }} />}
    {editing && <Dialog open fullWidth maxWidth="md" disableEscapeKeyDown aria-label="Редагування матеріалу">
      <DialogContent><DocumentFormPage mode="edit" reconciliation={{
        id: editing.material.id, updatedAt: editing.material.updatedAt, file: editing.file, hash: editing.hash,
        onCancel: () => setEditing(undefined), onSaved: () => { setEditing(undefined); onModified(); }
      }} /></DialogContent>
    </Dialog>}
  </Stack>;
}
