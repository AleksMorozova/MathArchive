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
  'falling-asleep': { scale: 1, ground: 237 },
  sleeping: { scale: 1, ground: 243 },
  waking: { scale: 1, ground: 243 }
};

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

export function noraAsset(file: string) {
  return `${import.meta.env.BASE_URL}nora/${file}`;
}

const loading = new Map<NoraAnimation, Promise<boolean>>();
const ready = new Set<NoraAnimation>();

export function isNoraAnimationReady(pose: NoraPose) {
  return pose !== 'empty' && pose !== 'error' && ready.has(pose);
}

export function loadNoraAnimation(animation: NoraAnimation) {
  const cached = loading.get(animation);
  if (cached) return cached;
  const { file, frames } = manifest.animations[animation];
  const promise = new Promise<boolean>((resolve) => {
    const image = new Image();
    image.onload = () => {
      const valid = image.naturalWidth === frames * manifest.frameWidth && image.naturalHeight === manifest.frameHeight;
      if (valid) ready.add(animation);
      resolve(valid);
    };
    image.onerror = () => resolve(false);
    image.src = noraAsset(file);
  });
  loading.set(animation, promise);
  return promise;
}

export const noraAnimationNames = Object.keys(manifest.animations) as NoraAnimation[];
