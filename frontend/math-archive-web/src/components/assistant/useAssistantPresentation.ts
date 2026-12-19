import { useEffect, useState } from 'react';

const key = 'matharchive.assistant.window.v1';
const fallback = { width: 720, height: 700 };
export function clampAssistantSize(width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const maxWidth = Math.max(1, viewportWidth - 32);
  const maxHeight = Math.max(1, viewportHeight - 32);
  return {
    width: Math.min(maxWidth, Math.max(420, Number.isFinite(width) ? width : fallback.width)),
    height: Math.min(maxHeight, Math.max(420, Number.isFinite(height) ? height : fallback.height)),
  };
}
function readSize() {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (value && Number.isFinite(value.width) && Number.isFinite(value.height) && value.width > 0 && value.height > 0)
      return { width: value.width as number, height: value.height as number };
  } catch { /* Browser storage is optional. */ }
  return fallback;
}

const viewportSize = () => ({ width: window.innerWidth, height: window.innerHeight, visibleHeight: window.visualViewport?.height ?? window.innerHeight });

export function useAssistantPresentation() {
  const [mode, setMode] = useState<'compact' | 'expanded' | 'full'>('compact');
  const [previous, setPrevious] = useState<'compact' | 'expanded'>('compact');
  const [preferred, setPreferred] = useState(readSize);
  const [viewport, setViewport] = useState(viewportSize);
  useEffect(() => {
    const resize = () => setViewport(viewportSize());
    window.addEventListener('resize', resize);
    const visual = window.visualViewport;
    visual?.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      visual?.removeEventListener('resize', resize);
    };
  }, []);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(preferred)); } catch { /* Browser storage is optional. */ }
  }, [preferred]);
  const size = clampAssistantSize(preferred.width, preferred.height, viewport.width, viewport.height);
  const resize = (width: number, height: number) => setPreferred(clampAssistantSize(width, height, viewport.width, viewport.height));
  const toggleFull = () => {
    if (mode === 'full') setMode(previous);
    else { setPrevious(mode); setMode('full'); }
  };
  return { mode, setMode, size, resize, toggleFull, visibleHeight: viewport.visibleHeight };
}
