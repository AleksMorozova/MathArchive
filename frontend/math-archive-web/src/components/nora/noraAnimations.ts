import manifest from './noraManifest.json';

export type NoraAnimation = keyof typeof manifest.animations;
export type NoraPose = NoraAnimation | 'empty' | 'error';

const staticFrames: Partial<Record<NoraAnimation, string>> = manifest.static;
// Align the paws to the original idle baseline. Running retains its airborne poses.
const poseAdjustments: Partial<Record<NoraAnimation, { scale: number; ground: number }>> = {
  walking: { scale: 1, ground: 240 },
  running: { scale: 1, ground: 237 },
  turning: { scale: 1.12, ground: 240 },
  curious: { scale: 1.20, ground: 246 },
  peeking: { scale: 1, ground: 243 },
  sleeping: { scale: 1, ground: 243 }
};

// Vertical pixel shifts baked into the two grounded transition sheets and their final static cells.
export const transitionOffsets = {
  'falling-asleep': [-4, -4, 1, 1, 5, 4],
  waking: [11, 12, 6, 4, -8, -8]
} as const;

export function noraAnimation(pose: NoraPose) {
  const name = pose === 'empty' || pose === 'error' ? 'idle' : pose;
  return {
    strip: pose === 'empty' || pose === 'error' ? null : manifest.animations[name],
    frameWidth: manifest.frameWidth,
    frameHeight: manifest.frameHeight,
    fallback: staticFrames[name] ?? staticFrames.idle!,
    ...poseAdjustments[name]
  };
}

export function noraDuration(animation: NoraAnimation) {
  return manifest.animations[animation].durationMs;
}

const urls = import.meta.glob<string>('./sprites/*.png', { eager: true, query: '?url', import: 'default' });

export function noraAsset(file: string) {
  return urls[`./sprites/${file}`];
}

const loading = new Map<string, Promise<boolean>>();
const ready = new Set<string>();

export function isNoraImageReady(url: string) {
  return ready.has(url);
}

export function decodeNoraImage(url: string, width: number, height: number) {
  const cached = loading.get(url);
  if (cached) return cached;
  const promise = new Promise<boolean>((resolve) => {
    const image = new Image();
    image.onload = async () => {
      if (image.naturalWidth !== width || image.naturalHeight !== height) {
        resolve(false);
        return;
      }
      try {
        await image.decode?.();
        ready.add(url);
        resolve(true);
      } catch { resolve(false); }
    };
    image.onerror = () => resolve(false);
    image.src = url;
  });
  loading.set(url, promise);
  void promise.then((success) => { if (!success) loading.delete(url); });
  return promise;
}

export function loadNoraAnimation(animation: NoraAnimation) {
  const { file, frames } = manifest.animations[animation];
  return decodeNoraImage(noraAsset(file), frames * manifest.frameWidth, manifest.frameHeight);
}

export function noraFrameAt(elapsed: number, frames: number, duration: number, loop: boolean) {
  const time = loop ? Math.max(0, elapsed) % duration : Math.max(0, elapsed);
  return Math.min(frames - 1, Math.floor(time * frames / duration));
}

export const noraAnimationNames = Object.keys(manifest.animations) as NoraAnimation[];
