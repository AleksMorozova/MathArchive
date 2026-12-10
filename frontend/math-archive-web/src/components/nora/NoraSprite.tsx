import { useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import { costumeSheet } from './NoraAccessory';
import { decodeNoraImage, isNoraImageReady, loadNoraAnimation, noraAnimation, noraAsset, type NoraAnimation, type NoraPose } from './noraAnimations';
import type { Appearance } from './noraAppearance';
import './nora.css';

function playback(pose: NoraPose, appearance: Appearance, reducedMotion: boolean) {
  const { strip, frameWidth, frameHeight, fallback, ground = 237, scale = 1 } = noraAnimation(pose);
  const animated = strip !== null && !reducedMotion;
  const frames = animated ? strip.frames : 1;
  return {
    pose, appearance, animated, ground, scale, frames, frameWidth, frameHeight,
    loop: animated && strip.loop, duration: animated ? strip.durationMs : 0,
    source: noraAsset(animated ? strip.file : fallback),
    costume: costumeSheet(appearance, pose, animated, fallback)
  };
}

type Playback = ReturnType<typeof playback>;
const firstFrame = playback('idle', 'default', true);

function ready(frame: Playback) {
  return isNoraImageReady(frame.source) && (!frame.costume || isNoraImageReady(frame.costume));
}

async function prepare(frame: Playback) {
  const [sprite, clothing] = await Promise.all([
    frame.animated ? loadNoraAnimation(frame.pose as NoraAnimation)
      : decodeNoraImage(frame.source, frame.frameWidth, frame.frameHeight),
    !frame.costume || decodeNoraImage(frame.costume, frame.frameWidth * frame.frames, frame.frameHeight * 1.125)
  ]);
  return sprite && clothing;
}

export function prepareNoraPlayback(pose: NoraAnimation, appearance: Appearance, reducedMotion = false) {
  return prepare(playback(pose, appearance, reducedMotion));
}

export function NoraSprite({ pose, appearance, reducedMotion, seasonalEffects = true, frame, replay = 0 }: {
  pose: NoraPose; appearance: Appearance; reducedMotion: boolean; seasonalEffects?: boolean; frame?: number; replay?: number;
}) {
  const requested = useMemo(() => playback(pose, appearance, reducedMotion), [pose, appearance, reducedMotion]);
  const [previous, setPrevious] = useState(firstFrame);
  const shown = ready(requested) ? requested : previous;
  useLayoutEffect(() => {
    let current = true;
    if (ready(requested)) {
      setPrevious(requested);
    } else {
      void (async () => {
        if (await prepare(requested)) {
          if (current) setPrevious(requested);
        } else if (current && requested.animated) {
          const fallback = playback(pose, appearance, true);
          if (await prepare(fallback) && current) setPrevious(fallback);
        }
      })();
    }
    return () => { current = false; };
  }, [requested, pose, appearance]);

  const manualFrame = frame === undefined ? undefined : Math.max(0, Math.min(shown.frames - 1, frame));
  return <span className="nora-sprite" aria-hidden="true" data-displayed-pose={shown.pose}
    data-displayed-appearance={shown.appearance}
    data-loading={requested !== shown && !ready(requested) || undefined}
    data-motion-paused={reducedMotion || undefined}
    style={{
      '--nora-scale': shown.scale,
      '--nora-ground': `${shown.ground * 100 / shown.frameHeight}%`,
      '--nora-ground-shift': `${(237 - shown.ground) * 100 / shown.frameHeight}%`
    } as CSSProperties}>
    <span className="nora-art">
      {shown.appearance === 'winter' && seasonalEffects && (shown.pose === 'idle' || shown.pose === 'happy') &&
        <span className="nora-snow-patch" />}
      <span className="nora-frame-window">
        <span key={`${shown.pose}:${shown.animated}:${replay}`} className="nora-frame-track"
          data-playing={shown.animated && manualFrame === undefined || undefined}
          data-loop={shown.loop} data-frames={shown.frames} data-duration={shown.duration}
          style={{
            '--nora-track-width': `${shown.frames * 100}%`,
            '--nora-steps': shown.frames,
            '--nora-last-frame': `${-(shown.frames - 1) * 100 / shown.frames}%`,
            '--nora-duration': `${shown.duration}ms`,
            transform: manualFrame === undefined ? undefined : `translateX(${-manualFrame * 100 / shown.frames}%)`
          } as CSSProperties}>
          <img className="nora-base-art" src={shown.source} alt="" />
          {shown.costume && <img className="nora-costume" src={shown.costume} alt="" />}
        </span>
      </span>
    </span>
  </span>;
}
