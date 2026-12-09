import { useEffect, useState, type RefObject } from 'react';

const restAfter = 180_000;
const pointerRadius = 200;

export function useNoraActivity(enabled: boolean, scope: string, restEnabled = true) {
  const [sleeping, setSleeping] = useState(false);
  const [pageHidden, setPageHidden] = useState(() => document.hidden);

  useEffect(() => {
    setSleeping(false);
    if (!enabled) return;
    if (!restEnabled) {
      const visibility = () => setPageHidden(document.hidden);
      visibility();
      document.addEventListener('visibilitychange', visibility);
      return () => document.removeEventListener('visibilitychange', visibility);
    }
    let lastActivity = Date.now();
    let resting = false;
    let timer: number;
    const check = () => {
      const remaining = restAfter - (Date.now() - lastActivity);
      if (remaining > 0) {
        timer = window.setTimeout(check, remaining);
      } else {
        resting = true;
        setSleeping(true);
      }
    };
    const wake = () => {
      lastActivity = Date.now();
      if (!resting) return;
      resting = false;
      setSleeping(false);
      timer = window.setTimeout(check, restAfter);
    };
    const visibility = () => {
      setPageHidden(document.hidden);
      if (!document.hidden && !resting && Date.now() - lastActivity >= restAfter) {
        window.clearTimeout(timer);
        check();
      }
    };
    setPageHidden(document.hidden);
    timer = window.setTimeout(check, restAfter);
    const events = ['pointerdown', 'pointermove', 'keydown', 'scroll'];
    for (const event of events) window.addEventListener(event, wake, { passive: true });
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, wake);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [enabled, scope, restEnabled]);

  return { sleeping, pageHidden };
}

export function useNoraPointer(enabled: boolean, anchor: RefObject<HTMLButtonElement | null>) {
  useEffect(() => {
    const button = anchor.current;
    if (!enabled || !button) return;

    let frame: number | null = null;
    let x = 0;
    let y = 0;
    let previous = '';
    const clear = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      previous = '';
      button.style.removeProperty('--nora-look');
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || document.hidden) return;
      x = event.clientX;
      y = event.clientY;
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const rect = button.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
          clear();
          return;
        }
        const dx = Math.max(rect.left - x, 0, x - rect.right);
        const dy = Math.max(rect.top - y, 0, y - rect.bottom);
        const distance = Math.hypot(dx, dy);
        const offset = (x - (rect.left + rect.width / 2)) / pointerRadius;
        const tilt = Math.max(-1, Math.min(1, offset)) * 3 * Math.max(0, 1 - distance / pointerRadius);
        const next = `${tilt.toFixed(1)}deg`;
        if (next === previous) return;
        previous = next;
        button.style.setProperty('--nora-look', next);
      });
    };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) clear();
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerout', leave);
    window.addEventListener('scroll', clear, { passive: true });
    document.addEventListener('visibilitychange', clear);
    return () => {
      clear();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerout', leave);
      window.removeEventListener('scroll', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [anchor, enabled]);
}
