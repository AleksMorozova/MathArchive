import { act, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as assets from './noraAnimations';
import { explorationDelay, noraTiming, planNoraTrip, safeTarget, travelTime, type TripKind } from './noraMovement';
import { useNoraExploration, useNoraModal } from './useNoraExploration';

function Harness({ enabled = true, scope = '/', busy = false, stationary = false, request = null }: {
  enabled?: boolean; scope?: string; busy?: boolean; stationary?: boolean; request?: { kind: TripKind; scope: string } | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  const mover = useRef<HTMLDivElement>(null);
  const modal = useNoraModal(enabled);
  const motion = useNoraExploration({ enabled: enabled && !busy && !modal, scope, root, mover, request });
  return <>
    <main id="public-main">
      <div className="nora-zone" data-stationary={stationary ? '' : undefined}>
        <div ref={root} data-testid="home">
          <div ref={mover} data-testid="mover"><span className="nora-sprite" /></div>
        </div>
      </div>
    </main>    <output>{motion ? `${motion.animation} ${motion.facing}` : 'idle'}</output>
  </>;
}

async function advance(ms: number) {
  await act(async () => { vi.advanceTimersByTime(ms); });
}

describe('Nora movement', () => {
  it('derives the walking and running duration from distance and faces the direction of travel', () => {
    expect(travelTime({ x: 0, y: 0 }, { x: 60, y: 80 }, 50)).toBe(2000);
    const walk = planNoraTrip('explore', { x: -60, y: 0 });
    expect(walk.map((step) => step.animation)).toEqual(['turning', 'walking', 'curious', 'walking']);
    expect(walk[1]).toMatchObject({ facing: 'left', duration: 1000 });
    expect(walk[3]).toMatchObject({ facing: 'right', behaviour: 'returning', position: { x: 0, y: 0 } });
    expect(planNoraTrip('play', { x: -60, y: 0 })[0]).toMatchObject({ animation: 'running', duration: 480 });
    expect(planNoraTrip('peek', { x: -60, y: -40 }, -22)[1]).toMatchObject({ animation: 'peeking', peekOffset: -22 });
    expect(planNoraTrip('peek', { x: -600, y: -600 })).toEqual([]);
  });

  it('uses bounded random delays and rejects unsafe or too short destinations', () => {
    expect(explorationDelay(() => 0)).toBe(45_000);
    expect(explorationDelay(() => 1)).toBe(120_000);
    expect(safeTarget(1800, 1650, 1850, 1500)).toEqual({ x: -105, y: 0 });
    expect(safeTarget(1800, 1780, 1850, 1500)).toBeNull();
    expect(safeTarget(1800, 1700, 1790, 1750)).toBeNull();
  });

  describe('scheduled movement', () => {
    const handles: { onfinish: (() => void) | null; cancel: ReturnType<typeof vi.fn> }[] = [];

    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(.5);
      vi.spyOn(assets, 'loadNoraAnimation').mockResolvedValue(true);
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1920);
      vi.stubGlobal('innerHeight', 1080);
      const animate = vi.fn(() => {
        const handle = { onfinish: null, cancel: vi.fn() };
        handles.push(handle);
        return handle;
      });
      Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.className === 'nora-zone') return new DOMRect(1570, 765, 320, 165);
        if (this.className === 'nora-sprite') return new DOMRect(1770, 790, 132, 132);
        return new DOMRect(1782, 790, 106, 132);
      });
      vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
        return [this.getBoundingClientRect()] as unknown as DOMRectList;
      });
    });

    afterEach(() => {
      handles.length = 0;
      Reflect.deleteProperty(HTMLElement.prototype, 'animate');
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it('waits before exploring, returns home, and schedules another bounded opportunity', async () => {
      render(<Harness />);
      await advance(noraTiming.entry - 1);
      expect(screen.getByRole('status')).toHaveTextContent('idle');
      await advance(1);
      expect(screen.getByRole('status')).toHaveTextContent('turning left');
      await advance(600);
      expect(screen.getByRole('status')).toHaveTextContent('walking left');
      await act(async () => handles[0].onfinish?.());
      expect(screen.getByRole('status')).toHaveTextContent('curious left');
      await advance(1000);
      expect(screen.getByRole('status')).toHaveTextContent('walking right');
      await act(async () => handles[1].onfinish?.());
      expect(screen.getByRole('status')).toHaveTextContent('idle');
      expect(screen.getByTestId('mover').style.transform).toBe('');
      await advance(explorationDelay(() => .5) - 1600);
      expect(screen.getByRole('status')).toHaveTextContent('turning left');
    });

    it.each(['resize', 'search', 'navigation', 'modal'] as const)('cancels for %s and ignores the previous completion', async (event) => {
      const { rerender, unmount } = render(<Harness />);
      await advance(noraTiming.entry + 0);
      await advance(600);
      const staleCompletion = handles[0].onfinish;
      let dialog: HTMLDialogElement | undefined;
      if (event === 'resize') {
        vi.mocked(Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth')!.get!).mockReturnValue(1800);
        act(() => window.dispatchEvent(new Event('resize')));
        await advance(20);
      }
      if (event === 'search') rerender(<Harness busy />);
      if (event === 'navigation') rerender(<Harness scope="/about" />);
      if (event === 'modal') {
        dialog = document.createElement('dialog');
        dialog.open = true;
        vi.spyOn(dialog, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 400, 400)] as unknown as DOMRectList);
        await act(async () => document.body.append(dialog!));
      }
      expect(handles[0].cancel).toHaveBeenCalledOnce();
      await act(async () => staleCompletion?.());
      expect(screen.getByRole('status')).toHaveTextContent('idle');
      expect(screen.getByTestId('mover').style.transform).toBe('');
      dialog?.remove();
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stays home if the walking asset is missing or the feature is disabled', async () => {
      vi.mocked(assets.loadNoraAnimation).mockImplementation(async (name) => name !== 'walking');
      const { rerender } = render(<Harness enabled={false} />);
      await advance(noraTiming.entry);
      expect(assets.loadNoraAnimation).not.toHaveBeenCalled();
      rerender(<Harness />);
      await advance(noraTiming.entry);
      expect(screen.getByRole('status')).toHaveTextContent('idle');
      expect(handles).toHaveLength(0);
    });

    it('returns from the currently painted position on ordinary input', async () => {
      render(<Harness />);
      await advance(noraTiming.entry);
      await advance(600);
      const moving = screen.getByTestId('mover');
      moving.style.transform = 'matrix(1, 0, 0, 1, -24, 0)';
      vi.stubGlobal('DOMMatrixReadOnly', class { m41 = -24; m42 = 0; });
      const staleFinish = handles[0].onfinish;
      act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' })));
      expect(screen.getByRole('status')).toHaveTextContent('walking right');
      expect(moving.animate).toHaveBeenLastCalledWith(
        [{ transform: 'translate3d(-24px, 0px, 0)' }, { transform: 'translate3d(0px, 0px, 0)' }],
        expect.objectContaining({ duration: 400 })
      );
      await act(async () => staleFinish?.());
      expect(screen.getByRole('status')).toHaveTextContent('walking right');
      await act(async () => handles[1].onfinish?.());
      expect(screen.getByRole('status')).toHaveTextContent('idle');
    });

    it('rejects movement when a zone has no clear path', async () => {
      const { rerender } = render(<Harness stationary request={{ kind: 'play', scope: '/' }} />);
      await act(async () => {});
      expect(handles).toHaveLength(0);
      rerender(<Harness request={{ kind: 'play', scope: '/' }} />);
      await act(async () => {});
      expect(screen.getByRole('status')).toHaveTextContent('running left');
      expect(handles).toHaveLength(1);
    });
  });
});
