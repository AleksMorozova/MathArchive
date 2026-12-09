import { act, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { NoraSprite } from './NoraSprite';
import * as assets from './noraAnimations';

afterEach(() => vi.restoreAllMocks());

it('changes pictures together after both assets decode, keeping the viewport and the previous frame', async () => {
  let resolveBase!: (value: boolean) => void;
  let resolveClothes!: (value: boolean) => void;
  const base = new Promise<boolean>((resolve) => { resolveBase = resolve; });
  const clothes = new Promise<boolean>((resolve) => { resolveClothes = resolve; });
  let delayCostume = false;
  vi.spyOn(assets, 'isNoraImageReady').mockReturnValue(false);
  vi.spyOn(assets, 'loadNoraAnimation').mockImplementation((pose) => pose === 'happy' ? base : Promise.resolve(true));
  vi.spyOn(assets, 'decodeNoraImage').mockImplementation(() => delayCostume ? clothes : Promise.resolve(true));
  const { container, rerender } = render(<NoraSprite pose="idle" appearance="winter" reducedMotion={false} />);
  const viewport = container.querySelector('.nora-sprite')!;
  await waitFor(() => expect(viewport.querySelector('.nora-costume')).toBeInTheDocument());
  const idleTrack = viewport.querySelector('[data-playing]');
  rerender(<NoraSprite pose="idle" appearance="winter" reducedMotion={false} seasonalEffects={false} />);
  expect(viewport.querySelector('[data-playing]')).toBe(idleTrack);

  delayCostume = true;
  rerender(<NoraSprite pose="happy" appearance="winter" reducedMotion={false} />);
  await act(async () => resolveBase(true));
  expect(viewport.getAttribute('data-displayed-pose')).toBe('idle');
  expect(viewport).toHaveAttribute('data-loading', 'true');
  await act(async () => resolveClothes(true));
  expect(container.querySelector('.nora-sprite')).toBe(viewport);
  expect(viewport.getAttribute('data-displayed-pose')).toBe('happy');
  expect(viewport.querySelectorAll('[data-playing]')).toHaveLength(1);
  expect(viewport.querySelector('.nora-base-art')?.parentElement)
    .toBe(viewport.querySelector('.nora-costume')?.parentElement);
});

it('ignores a sheet that finishes loading after the requested pose changes', async () => {
  let finish!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => { finish = resolve; });
  vi.spyOn(assets, 'isNoraImageReady').mockReturnValue(false);
  vi.spyOn(assets, 'loadNoraAnimation').mockImplementation((pose) => pose === 'happy' ? pending : Promise.resolve(true));
  const { container, rerender } = render(<NoraSprite pose="happy" appearance="default" reducedMotion={false} />);
  rerender(<NoraSprite pose="idle" appearance="default" reducedMotion={false} />);
  await act(async () => finish(true));
  expect(container.querySelector('.nora-sprite')).toHaveAttribute('data-displayed-pose', 'idle');
});

it('steps through exact cells, loops, and holds the final frame of one-shots', () => {
  expect([0, 129, 130, 649, 650].map((ms) => assets.noraFrameAt(ms, 6, 780, false))).toEqual([0, 0, 1, 4, 5]);
  expect(assets.noraFrameAt(780, 6, 780, false)).toBe(5);
  expect(assets.noraFrameAt(780, 6, 780, true)).toBe(0);
});

it.each(assets.noraAnimationNames)('ships every %s sheet with the exact declared cell dimensions', (pose) => {
  const { strip, frameWidth, frameHeight } = assets.noraAnimation(pose);
  const png = readFileSync('src/components/nora/sprites/' + strip!.file);
  expect(png.toString('ascii', 12, 16)).toBe('IHDR');
  expect(png.readUInt32BE(16)).toBe(strip!.frames * frameWidth);
  expect(png.readUInt32BE(20)).toBe(frameHeight);
});
