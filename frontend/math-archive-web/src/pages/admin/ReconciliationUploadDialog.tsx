import {
  Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  MenuItem, Stack, TextField, Typography
} from '@mui/material';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { getApiErrorMessage, isApiError } from '../../api/apiErrors';
import { createDocument } from '../../api/documentsApi';
import { queryKeys } from '../../api/queryKeys';
import { documentTypeOptions } from '../../constants/documentTypes';
import { schoolGrades } from '../../constants/grades';
import { documentFormData, documentFormSchema, type DocumentForm } from './documentForm';
import { gradeLabel, type Result } from './localReconciliation';

type Draft = { uploadId: string; row: Result; form: DocumentForm; saved?: boolean; error?: string };

export function ReconciliationUploadDialog({ rows, maximumTrainerSize, onClose }: {
  rows: Result[]; maximumTrainerSize: number; onClose: (changed: boolean) => void;
}) {
  const client = useQueryClient();
  const [drafts, setDrafts] = useState<Draft[]>(() => rows.map(row => {
    const file = row.local!.file;
    const trainer = /\.html$/i.test(file.name);
    const grade = row.grade === 'unknown' ? null : row.grade;
    return { uploadId: crypto.randomUUID(), row, form: {
      file, title: file.name.replace(/\.[^.]+$/, '').slice(0, 200), description: '', topic: '',
      grade, materialScope: row.grade === null ? 'general' : 'grade',
      documentType: trainer ? 'InteractiveTrainer' : '', trainerGrades: grade === null ? [] : [grade], trainerPublished: true
    } };
  }));
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const pending = useRef(false);
  const draft = drafts[index];
  const form = draft.form;
  const saved = drafts.filter(item => item.saved).length;
  const trainer = form.documentType === 'InteractiveTrainer';

  function edit(update: Partial<DocumentForm>) {
    setDrafts(current => current.map((item, at) => at === index ? { ...item, error: undefined, form: { ...item.form, ...update } } : item));
  }

  async function submit() {
    if (pending.current) return;
    const schema = documentFormSchema('create', maximumTrainerSize);
    const checked = drafts.map(item => {
      if (item.saved) return item;
      const validation = schema.safeParse(item.form);
      return { ...item, error: validation.success ? undefined : validation.error.issues.map(issue => issue.message).join(' ') };
    });
    setDrafts(checked);
    const firstInvalid = checked.findIndex(item => item.error);
    if (firstInvalid >= 0) { setIndex(firstInvalid); return; }
    pending.current = true;
    setBusy(true);
    setProgress(0);
    let firstFailure: number | undefined;
    try {
      for (let at = 0; at < checked.length; at++) {
        const item = checked[at];
        if (item.saved) continue;
        setIndex(at);
        const data = documentFormData(item.form);
        data.append('uploadId', item.uploadId);
        if (item.row.hash) data.append('expectedContentHash', item.row.hash);
        try {
          await createDocument(data, setProgress);
          setDrafts(current => current.map((value, position) => position === at ? { ...value, saved: true } : value));
        } catch (error) {
          firstFailure ??= at;
          const message = isApiError(error) && error.status === 409
            ? 'Стан файлу або матеріалів змінився. Закрийте вікно й повторіть звірку.'
            : getApiErrorMessage(error, 'Не вдалося завантажити файл.');
          setDrafts(current => current.map((value, position) => position === at ? { ...value, error: message } : value));
        }
        setProgress(0);
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: ['documents'] }),
        client.invalidateQueries({ queryKey: queryKeys.storageAudit })
      ]);
      if (firstFailure === undefined) onClose(true);
      else setIndex(firstFailure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const disabled = busy || !!draft.saved;
  return <Dialog open fullWidth maxWidth="sm" disableEscapeKeyDown aria-labelledby="reconcile-upload-title">
    <DialogTitle id="reconcile-upload-title">Перевірка даних перед завантаженням</DialogTitle>
    <DialogContent><Stack gap={2} sx={{ pt: 1 }}>
      <Typography>Вибрано: {drafts.length} · Завантажено: {saved}{busy && ' · Поточний файл: ' + progress + '%'}</Typography>
      {drafts.length > 1 && <TextField select label="Файл для перегляду" value={index} disabled={busy} onChange={event => setIndex(Number(event.target.value))}>
        {drafts.map((item, at) => <MenuItem key={item.row.id} value={at}>{item.form.file?.name} · {item.form.documentType === 'InteractiveTrainer'
          ? item.form.trainerGrades.map(grade => grade + ' клас').join(', ') || 'Клас не визначено'
          : gradeLabel(schoolGrades.find(grade => grade === item.form.grade) ?? (item.form.materialScope === 'general' ? null : 'unknown'))}
          {item.saved ? ' ✓' : item.error ? ' — перевірте дані' : ''}</MenuItem>)}
      </TextField>}
      <Typography sx={{ overflowWrap: 'anywhere' }}>{draft.row.local?.folder && draft.row.local.folder + '/'}{form.file?.name}</Typography>
      {draft.error && <Alert severity="error">{draft.error}</Alert>}
      {draft.saved && <Alert severity="success">Файл завантажено.</Alert>}
      <TextField label="Назва" value={form.title} disabled={disabled} onChange={event => edit({ title: event.target.value })} />
      <TextField label="Опис" value={form.description} multiline disabled={disabled} onChange={event => edit({ description: event.target.value })} />
      <TextField label="Тема" value={form.topic} disabled={disabled} onChange={event => edit({ topic: event.target.value })} />
      <TextField select label="Тип матеріалу" value={form.documentType} disabled={disabled} onChange={event => edit({ documentType: event.target.value })}>
        <MenuItem value="">Оберіть тип матеріалу</MenuItem>
        {documentTypeOptions.map(option => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
      </TextField>
      {trainer ? <>
        <TextField select label="Класи тренажера" value={form.trainerGrades} disabled={disabled} slotProps={{ select: { multiple: true } }}
          onChange={event => edit({ trainerGrades: event.target.value as unknown as number[] })}>
          {schoolGrades.map(grade => <MenuItem key={grade} value={grade}>{gradeLabel(grade)}</MenuItem>)}
        </TextField>
        <FormControlLabel label="Опубліковано" control={<Checkbox checked={form.trainerPublished} disabled={disabled}
          onChange={(_, checked) => edit({ trainerPublished: checked })} />} />
      </> : <TextField select label="Клас матеріалу" value={form.grade ?? (form.materialScope === 'general' ? 'general' : 'unset')} disabled={disabled} onChange={event => {
        const grade = event.target.value === 'general' || event.target.value === 'unset' ? null : Number(event.target.value);
        edit({ grade, materialScope: event.target.value === 'general' ? 'general' : 'grade' });
      }}>
        <MenuItem value="unset" disabled>Оберіть клас</MenuItem>
        <MenuItem value="general">Загальні матеріали</MenuItem>
        {schoolGrades.map(grade => <MenuItem key={grade} value={grade}>{gradeLabel(grade)}</MenuItem>)}
      </TextField>}
    </Stack></DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={() => onClose(saved > 0)}>Закрити</Button>
      <Button variant="contained" disabled={busy || saved === drafts.length} onClick={() => void submit()}>
        {busy ? 'Завантажуємо…' : 'Підтвердити завантаження (' + (drafts.length - saved) + ')'}
      </Button>
    </DialogActions>
  </Dialog>;
}
