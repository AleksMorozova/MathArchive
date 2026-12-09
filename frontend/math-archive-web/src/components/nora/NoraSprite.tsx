import { useEffect, useState, type CSSProperties } from 'react';
import { isNoraAnimationReady, loadNoraAnimation, noraAnimation, noraAsset, type NoraPose } from './noraAnimations';
import type { Appearance } from './noraAppearance';
import { NoraAccessory } from './NoraAccessory';
import './nora.css';

export function NoraSprite({ pose, appearance, reducedMotion, seasonalEffects = true }: {
  pose: NoraPose; appearance: Appearance; reducedMotion: boolean; seasonalEffects?: boolean;
}) {
  const { strip, frameWidth, frameHeight, fallback, ground = 237, scale = 1 } = noraAnimation(pose);
  const [ready, setReady] = useState(!strip || isNoraAnimationReady(pose) || ['idle', 'happy', 'digging', 'found'].includes(pose));
  useEffect(() => {
    if (!strip || ready || reducedMotion || pose === 'empty' || pose === 'error') return;
    let current = true;
    void loadNoraAnimation(pose).then((loaded) => { if (current) setReady(loaded); });
    return () => { current = false; };
  }, [pose, ready, reducedMotion, strip]);
  const endsOnStatic = pose === 'happy' || pose === 'found';
  const staticFrame = !reducedMotion && !ready && pose === 'falling-asleep' ? 'idle-static.png' : fallback;
  return (
    <span className="nora-sprite" aria-hidden="true" data-once={strip?.loop === false} data-final-static={endsOnStatic}
      style={strip ? {
        '--nora-sheet': `url("${noraAsset(strip.file)}")`,
        '--nora-frames': strip.frames,
        '--nora-duration': `${strip.durationMs}ms`,
        '--nora-scale': scale,
        '--nora-ground': `${ground * 100 / frameHeight}%`,
        '--nora-ground-shift': `${(237 - ground) * 100 / frameHeight}%`,
        aspectRatio: `${frameWidth} / ${frameHeight}`
      } as CSSProperties : undefined}>
      <span className="nora-art">
        {appearance === 'winter' && seasonalEffects && (pose === 'idle' || pose === 'happy') && <span className="nora-snow-patch" />}
        <img src={noraAsset(staticFrame)} alt="" decoding="async" onError={(event) => {
          if (event.currentTarget.getAttribute('src') !== noraAsset('idle-static.png')) {
            event.currentTarget.src = noraAsset('idle-static.png');
          } else {
            event.currentTarget.style.opacity = '0';
          }
        }} />
        {strip && ready && !reducedMotion && <span className="nora-strip" />}
        <NoraAccessory appearance={appearance} pose={pose} staticFile={staticFrame} animated={Boolean(strip && ready && !reducedMotion)} />
      </span>
    </span>
  );
}


