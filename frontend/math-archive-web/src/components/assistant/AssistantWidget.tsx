import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import CloseIcon from '@mui/icons-material/Close';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import CloseFullscreenIcon from '@mui/icons-material/CloseFullscreen';
import AspectRatioIcon from '@mui/icons-material/AspectRatio';
import RemoveIcon from '@mui/icons-material/Remove';
import { Box, Fab, IconButton, Paper, Portal, Stack, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import FocusTrap from '@mui/material/Unstable_TrapFocus';
import { useLocation } from 'react-router-dom';
import { useAssistantSession } from './AssistantSession';
import { useAssistantPresentation } from './useAssistantPresentation';

const AssistantChat = lazy(() => import('./AssistantChat').then(module => ({ default: module.AssistantChat })));
export function AssistantWidget({ open, setOpen, focusRequest, onFull }: { open: boolean; setOpen: (open: boolean) => void; focusRequest: number; onFull: (full: boolean) => void }) {
  const { available } = useAssistantSession();
  const [started, setStarted] = useState(open);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusClose = useCallback((button: HTMLButtonElement | null) => { closeButton.current = button; if (open) button?.focus(); }, [open]);
  useEffect(() => { if (open) setStarted(true); }, [open]);
  useEffect(() => { if (focusRequest) closeButton.current?.focus(); }, [focusRequest]);
  const launcher = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; width: number; height: number } | null>(null);
  const narrow = useMediaQuery(useTheme().breakpoints.down('sm'));
  const touchTablet = useMediaQuery('(pointer: coarse) and (max-width: 1024px)');
  const mobile = narrow || touchTablet;
  const { mode, setMode, size, resize, toggleFull, visibleHeight } = useAssistantPresentation();
  const location = useLocation();
  const full = mobile || mode === 'full';
  const close = () => setOpen(false);
  useEffect(() => { onFull(open && full && location.pathname !== '/assistant'); return () => onFull(false); }, [full, open, location.pathname, onFull]);
  useEffect(() => {
    if (!open && started) launcher.current?.focus();
  }, [open, started]);
  useEffect(() => {
    if (!open || !full) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, [open, full]);
  if ((!available && !open) || location.pathname === '/assistant') return null;
  return <>
    <Tooltip title="AI-помічник"><Fab ref={launcher} className="public-assistant-launcher" aria-label="AI-помічник" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'assistant-panel' : undefined} onClick={() => { setStarted(true); setOpen(true); }} sx={{ position: 'fixed', right: 'max(16px, env(safe-area-inset-right))', bottom: 'max(16px, env(safe-area-inset-bottom))', zIndex: theme => theme.zIndex.drawer - 1, bgcolor: '#E8AE18', color: '#082B5C', width: 56, height: 56, '&:hover': { bgcolor: '#F3C44B' } }}><ChatBubbleOutlineIcon /></Fab></Tooltip>
    {(started || open) && <Portal><FocusTrap open={open && full} disableRestoreFocus>
      <Paper role="dialog" tabIndex={-1} aria-labelledby="assistant-panel-title" aria-modal={full || undefined}
        id="assistant-panel" hidden={!open}
        onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); if (mode === 'full' && !mobile) toggleFull(); else close(); } }}
        elevation={8} sx={{ position: 'fixed', zIndex: theme => theme.zIndex.modal, right: full ? 0 : 2,
          top: full ? 0 : 'auto', bottom: full ? 'auto' : 2,
          width: full ? '100%' : mode === 'expanded' ? size.width : 480, maxWidth: full ? '100%' : 'calc(100vw - 32px)',
          height: full ? `min(100dvh, ${visibleHeight}px)` : mode === 'expanded' ? size.height : 'min(640px, calc(100dvh - 32px))',
          borderRadius: full ? 0 : '20px', overflow: 'hidden', bgcolor: '#FFFDF6',
        }}>
      <Stack sx={{ height: '100%', minHeight: 0 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 2, pt: full ? 'max(8px, env(safe-area-inset-top))' : 1, pb: 1, bgcolor: '#082B5C', color: '#FFFDF6', flexShrink: 0 }}>
          <Stack direction="row" alignItems="center" gap={1}><ChatBubbleOutlineIcon sx={{ color: '#E8AE18' }} /><Typography id="assistant-panel-title" fontWeight={700}>AI-помічник</Typography></Stack>
          <Stack direction="row" sx={{ '& .MuiIconButton-root': { color: '#FFFDF6', width: 44, height: 44, '&:hover': { bgcolor: '#164476' } } }}>
            {!full && <Tooltip title={mode === 'compact' ? 'Розширити вікно' : 'Компактне вікно'}><IconButton color="inherit" aria-label={mode === 'compact' ? 'Розширити вікно' : 'Компактне вікно'} onClick={() => setMode(mode === 'compact' ? 'expanded' : 'compact')}><AspectRatioIcon /></IconButton></Tooltip>}
            {!mobile && <Tooltip title={full ? 'Відновити вікно' : 'На весь екран'}><IconButton color="inherit" aria-label={full ? 'Відновити вікно' : 'На весь екран'} onClick={event => { toggleFull(); event.currentTarget.focus(); }}>{full ? <CloseFullscreenIcon /> : <OpenInFullIcon />}</IconButton></Tooltip>}
            <Tooltip title="Згорнути AI-помічника"><IconButton color="inherit" aria-label="Згорнути AI-помічника" onClick={close}><RemoveIcon /></IconButton></Tooltip>
            <Tooltip title="Закрити AI-помічника"><IconButton ref={focusClose} color="inherit" aria-label="Закрити AI-помічника" onClick={close}><CloseIcon /></IconButton></Tooltip>
          </Stack>
        </Stack>
        {!full && mode === 'expanded' && <Box component="button" type="button" aria-label="Змінити розмір вікна стрілками" title="Перетягни або скористайся стрілками"
          sx={{ position: 'absolute', top: 0, left: 0, zIndex: 2, width: 20, height: 20, border: 0, bgcolor: '#E8AE18', color: '#082B5C', cursor: 'nwse-resize', touchAction: 'none', userSelect: 'none' }}
          onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, ...size }; }}
          onPointerMove={event => { const start = drag.current; if (start?.id === event.pointerId) resize(start.width + start.x - event.clientX, start.height + start.y - event.clientY); }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={event => {
            const change = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] }[event.key];
            if (change) { event.preventDefault(); resize(size.width + change[0], size.height + change[1]); }
          }}>↖</Box>}
        <Box sx={{ flex: 1, minHeight: 0 }}><Suspense fallback={<Typography role="status" sx={{ p: 2 }}>Відкриваємо помічника…</Typography>}><AssistantChat onNavigate={close} /></Suspense></Box>
      </Stack>
      </Paper>
    </FocusTrap></Portal>}
  </>;
}
