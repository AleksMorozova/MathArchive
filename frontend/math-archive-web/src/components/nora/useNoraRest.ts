import { useEffect, useRef, useState } from 'react';
import { loadNoraAnimation, noraDuration, type NoraAnimation } from './noraAnimations';

export function useNoraRest(sleeping: boolean, enabled: boolean, scope: string, prepare = loadNoraAnimation) {
  const wasSleeping = useRef(false);
  const [phase, setPhase] = useState<NoraAnimation | null>(null);

  useEffect(() => {
    wasSleeping.current = false;
    setPhase(null);
  }, [scope]);

  useEffect(() => {
    let current = true;
    let timer = 0;
    if (!enabled) {
      wasSleeping.current = false;
      setPhase(null);
    } else if (sleeping) {
      wasSleeping.current = true;
      setPhase('falling-asleep');
      void prepare('falling-asleep').then((available) => {
        if (!current) return;
        if (!available) {
          setPhase('sleeping');
          return;
        }
        void prepare('sleeping');
        timer = window.setTimeout(() => {
          setPhase('sleeping');
          void prepare('waking');
        }, noraDuration('falling-asleep'));
      });
    } else if (wasSleeping.current) {
      wasSleeping.current = false;
      setPhase('waking');
      void prepare('waking').then((available) => {
        if (!current) return;
        if (!available) { setPhase(null); return; }
        timer = window.setTimeout(() => setPhase(null), noraDuration('waking'));
      });
    } else {
      setPhase(null);
    }
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [enabled, scope, sleeping, prepare]);

  return phase;
}
