import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert, Box, Button, Card, CardActionArea, CardContent, Chip, FormControlLabel, MenuItem,
  Stack, Switch, TextField, Typography, useMediaQuery
} from '@mui/material';
import { getApiErrorMessage } from '../../api/apiErrors';
import { defaultNoraSettings, noraSettingsQuery, saveNoraSettings, type NoraSettings } from '../../api/noraApi';
import { ErrorState, LoadingState } from '../../components/StateView';
import { NoraSeasonalEffect } from '../../components/nora/NoraAccessory';
import { NoraSprite } from '../../components/nora/NoraSprite';
import {
  appearanceLabel, appearanceOptions, appearances, resolveAppearance, useKyivDate, type AppearancePreference
} from '../../components/nora/noraAppearance';

const animations = {
  idle: 'Очікування', happy: 'Радість', walking: 'Ходьба', running: 'Біг',
  sleeping: 'Сон', digging: 'Пошук матеріалів'
} as const;
type PreviewAnimation = keyof typeof animations;
const interactions = {
  hoverReaction: 'Реакція на наведення курсора',
  searchReaction: 'Реакція на пошук матеріалів',
  downloadReaction: 'Реакція на завантаження',
  idleSleep: 'Засинання після бездіяльності',
  recentMaterialsHint: 'Підказка про нещодавні матеріали'
} as const;

export function AdminNoraPage() {
  const client = useQueryClient();
  const settings = useQuery(noraSettingsQuery);
  const [draft, setDraft] = useState<NoraSettings | null>(null);
  const [pose, setPose] = useState<PreviewAnimation>('idle');
  const [replay, setReplay] = useState(0);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const date = useKyivDate();
  const save = useMutation({
    mutationFn: saveNoraSettings,
    onSuccess: (saved) => {
      client.setQueryData(noraSettingsQuery.queryKey, saved);
      setDraft(null);
    }
  });

  if (settings.isPending) return <LoadingState text="Завантажуємо налаштування Нори…" />;
  if (!settings.data) return <ErrorState title="Не вдалося завантажити налаштування Нори"
    action={<Button onClick={() => void settings.refetch()}>Повторити</Button>} />;
  if (!settings.data.behaviorMode) return <ErrorState title="Сервер ще не підтримує нові налаштування Нори"
    message="Після оновлення сервера завантажте налаштування повторно."
    action={<Button onClick={() => void settings.refetch()}>Повторити</Button>} />;

  const current = draft ?? settings.data;
  const selection = current.appearanceMode === 'automatic' ? 'auto' : current.selectedAppearance;
  const effectiveAppearance = resolveAppearance(selection, date);
  const season = resolveAppearance('auto', date);
  const saved = settings.data;
  const dirty = (Object.keys(defaultNoraSettings) as (keyof NoraSettings)[]).some((key) => current[key] !== saved[key]);

  function change(patch: Partial<NoraSettings>) {
    save.reset();
    setDraft({ ...current, ...patch });
  }

  function selectAppearance(option: AppearancePreference) {
    change(option === 'auto' ? { appearanceMode: 'automatic' } : { appearanceMode: 'manual', selectedAppearance: option });
  }

  return <Stack gap={3}>
    <Typography variant="h4" component="h1">Нора</Typography>
    <Card variant="outlined" component="section" aria-labelledby="nora-general">
      <CardContent>
        <Typography id="nora-general" variant="h6" component="h2" sx={{ mb: 1 }}>Загальні налаштування</Typography>
        <Stack alignItems="flex-start" gap={1}>
          <FormControlLabel control={<Switch checked={current.isEnabled} disabled={save.isPending}
            onChange={(_, isEnabled) => change({ isEnabled })} />} label="Показувати Нору на сайті" />
          <TextField select label="Режим поведінки" size="small" value={current.behaviorMode} disabled={save.isPending}
            sx={{ width: 'min(100%, 240px)' }} onChange={(event) => change({ behaviorMode: event.target.value as NoraSettings['behaviorMode'] })}>
            <MenuItem value="calm">Спокійний</MenuItem>
            <MenuItem value="active">Активний</MenuItem>
          </TextField>
          <FormControlLabel control={<Switch checked={current.autonomousExploration} disabled={save.isPending}
            onChange={(_, autonomousExploration) => change({ autonomousExploration })} />} label="Дозволити самостійні прогулянки" />
          <Typography variant="body2" color="text.secondary">Прогулянки доступні в активному режимі, коли на сторінці є безпечне місце.</Typography>
        </Stack>
      </CardContent>
    </Card>
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" component="h2">Поточний вигляд</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(220px, 1fr) 1fr' }, gap: 3, mt: 2 }}>
          <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center', minHeight: 270,
            bgcolor: 'action.hover', borderRadius: 3, overflow: 'hidden', '--nora-size': 'min(220px, 64vw)' }}>
            <NoraSprite key={`${effectiveAppearance}:${pose}:${replay}`} pose={pose} appearance={effectiveAppearance}
              reducedMotion={reducedMotion} seasonalEffects={current.seasonalEffectsEnabled} />
            {pose === 'happy' && current.seasonalEffectsEnabled && <NoraSeasonalEffect key={replay} appearance={effectiveAppearance} reducedMotion={reducedMotion} />}
          </Box>
          <Stack gap={1.5} justifyContent="center" alignItems="flex-start">
            <Typography variant="h5" component="p">{appearanceLabel(effectiveAppearance)}</Typography>
            <Stack direction="row" gap={1} flexWrap="wrap">
              <Chip label={current.isEnabled ? 'Нора увімкнена' : 'Нора вимкнена'} variant="outlined" size="small" />
              <Chip label={selection === 'auto' ? 'Автоматичний режим' : 'Ручний режим'} size="small" />
            </Stack>
            <Typography variant="body2" color="text.secondary">Сезон за київським часом — {appearanceLabel(season)}</Typography>
            <Typography component="h3" variant="subtitle1">Перевірка анімацій</Typography>
            <TextField select label="Анімація" size="small" value={pose} fullWidth
              onChange={(event) => setPose(event.target.value as PreviewAnimation)}>
              {Object.entries(animations).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
            <Button size="small" onClick={() => setReplay((value) => value + 1)}>Відтворити знову</Button>
          </Stack>
        </Box>
      </CardContent>
    </Card>
    <Box component="section" aria-labelledby="nora-appearances">
      <Typography id="nora-appearances" variant="h6" component="h2" sx={{ mb: 1.5 }}>Зовнішній вигляд</Typography>
      <FormControlLabel sx={{ mb: 1.5 }} control={<Switch checked={current.seasonalEffectsEnabled} disabled={save.isPending}
        onChange={(_, seasonalEffectsEnabled) => change({ seasonalEffectsEnabled })} />} label="Сезонні декоративні ефекти" />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))',
        sm: 'repeat(3, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' }, gap: 1.5 }}>
        {appearanceOptions.map((option) => (
          <Card key={option} variant="outlined" sx={{ borderColor: option === selection ? 'primary.main' : 'divider' }}>
            <CardActionArea aria-pressed={option === selection} disabled={save.isPending} onClick={() => selectAppearance(option)}
              sx={{ height: '100%', display: 'grid', alignContent: 'start', p: 1.5, textAlign: 'left' }}>
              <Box sx={{ '--nora-size': 'min(100px, 25vw)', mx: 'auto', pt: 1 }}>
                <NoraSprite pose="idle" appearance={option === 'auto' ? season : option} reducedMotion seasonalEffects={current.seasonalEffectsEnabled} />
              </Box>
              <Typography variant="subtitle2" component="span">{appearanceLabel(option)}</Typography>
              <Typography variant="body2" component="span" color="text.secondary">
                {option === 'auto' ? 'Костюм змінюється за київським календарем.' : appearances[option].description}
              </Typography>
            </CardActionArea>
          </Card>
        ))}
      </Box>
    </Box>
    <Card variant="outlined" component="section" aria-labelledby="nora-interactions">
      <CardContent>
        <Typography id="nora-interactions" variant="h6" component="h2" sx={{ mb: 1 }}>Взаємодія</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' } }}>
          {(Object.keys(interactions) as (keyof typeof interactions)[]).map((key) =>
            <FormControlLabel key={key} label={interactions[key]} control={<Switch checked={current[key]}
              disabled={save.isPending} onChange={(_, checked) => change({ [key]: checked })} />} />)}
        </Box>
      </CardContent>
    </Card>
    {save.isSuccess && <Alert severity="success">Налаштування Нори збережено.</Alert>}
    {save.isError && <Alert severity="error">{getApiErrorMessage(save.error, 'Не вдалося зберегти налаштування Нори.')}</Alert>}
    <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5}>
      <Button variant="contained" disabled={!dirty || save.isPending} onClick={() => save.mutate(current)}>
        {save.isPending ? 'Зберігаємо…' : 'Зберегти налаштування'}
      </Button>
      <Button disabled={!dirty || save.isPending} onClick={() => { setDraft(null); save.reset(); }}>Скасувати зміни</Button>
    </Stack>
  </Stack>;
}
