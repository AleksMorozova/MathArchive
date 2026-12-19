import { useId, useLayoutEffect, useRef, useState } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import { Box, Button, Dialog, DialogContent, DialogTitle, FormControlLabel, IconButton, Stack, Switch, useMediaQuery, useTheme } from '@mui/material';
import type { AssistantDraft } from '../assistant/AssistantSession';
import { dailyMathFact } from './dailyMathFact';
import { NoraDiary } from './NoraDiary';
import type { useNoraMaterialHistory } from './useNoraMaterialHistory';
import './noraDiary.css';

export function NoraNotebook({ history, onClose, onNavigate, onExplore, restoreFocus = false }: {
  history: ReturnType<typeof useNoraMaterialHistory>;
  onExplore?: (draft: AssistantDraft) => void;
  onClose: () => void; onNavigate: () => void; restoreFocus?: boolean;
}) {
  const [fact] = useState(() => dailyMathFact(new Date()));
  const title = useId();
  const subtitle = useId();
  const [confirm, setConfirm] = useState(false);
  const clearButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const mobile = useMediaQuery(useTheme().breakpoints.down('sm'));

  useLayoutEffect(() => {
    if (confirm || !returnFocus.current) return;
    returnFocus.current = false;
    (history.materials.length ? clearButton : closeButton).current?.focus();
  }, [confirm, history.materials.length]);

  function finishClear(clear: boolean) {
    if (clear) history.clear();
    returnFocus.current = true;
    setConfirm(false);
  }

  return <Dialog open onClose={confirm ? () => finishClear(false) : onClose}
    fullScreen={mobile} fullWidth maxWidth="sm" aria-labelledby={title} aria-describedby={subtitle} disableRestoreFocus={!restoreFocus}
    slotProps={{ paper: { className: 'nora-notebook' } }}>
    <DialogTitle id={`${title}-heading`} className="nora-notebook-title">
      <span><span id={title}>Наші пригоди</span><small id={subtitle}>Я пам’ятаю, які матеріали ми вже переглядали.</small></span>
      <IconButton ref={closeButton} aria-label="Закрити щоденник" onClick={onClose}><CloseIcon /></IconButton>
    </DialogTitle>
    <DialogContent dividers className="nora-notebook-body">
      {confirm ? <section>
        <h2>Очистити історію переглядів?</h2>
        <p>Записи буде видалено зі щоденника в цьому браузері.</p>
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button autoFocus onClick={() => finishClear(false)}>Скасувати</Button>
          <Button color="error" onClick={() => finishClear(true)}>Очистити історію</Button>
        </Stack>
      </section> : <>
        <Box component="section" sx={{ mb: 2, px: 2, py: 1, border: '1px solid', borderColor: 'divider', borderRadius: '12px' }}>
          <h2>Математичний факт дня</h2>
          <p>{fact.explanation}</p>
          <details><summary>Спробувати коротку задачу</summary>
            <p>{fact.challenge}</p>
            <details><summary>Показати пояснення</summary><p>{fact.solution}</p></details>
          </details>
          {onExplore && <Button size="small" onClick={() => onExplore({ question: fact.question })}>Дізнатися більше з AI-помічником</Button>}
        </Box>
        <NoraDiary materials={history.materials} enabled={history.enabled} onNavigate={onNavigate} onRemove={history.remove} />
        <Box component="footer" className="nora-history-privacy">
          <p>Історія переглядів зберігається лише в цьому браузері.</p>
          <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between">
            <FormControlLabel label="Записувати історію переглядів"
              control={<Switch size="small" checked={history.enabled} onChange={(_, enabled) => history.setEnabled(enabled)} />} />
            <Button ref={clearButton} size="small" disabled={!history.materials.length}
              onClick={() => setConfirm(true)}>Очистити історію</Button>
          </Stack>
        </Box>
      </>}
    </DialogContent>
  </Dialog>;
}
