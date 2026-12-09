import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { loadNoraAnimation, type NoraAnimation } from './noraAnimations';
import {
  explorationDelay, home, noraTiming, planNoraTrip, safeTarget, travelTime,
  type MotionStep, type Point, type TripKind
} from './noraMovement';

const modalSelector = '.MuiModal-root, dialog[open], [role="dialog"][aria-modal="true"], .MuiSnackbar-root';
const controlSelector = 'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]';

function hasModal() {
  return [...document.querySelectorAll<HTMLElement>(modalSelector)].some((node) =>
    !node.closest('[aria-hidden="true"]') && node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== 'hidden');
}

export function useNoraModal(enabled: boolean) {
  const [modal, setModal] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let previous: boolean | undefined;
    const update = () => {
      const next = hasModal();
      if (next !== previous) setModal(next);
      previous = next;
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['open', 'aria-hidden', 'aria-modal', 'role']
    });
    return () => observer.disconnect();
  }, [enabled]);
  return enabled && modal;
}

type Options = {
  enabled: boolean;
  scope: string;
  mover: RefObject<HTMLDivElement | null>;
  root: RefObject<HTMLDivElement | null>;
  request: { kind: TripKind; scope: string } | null;
  prepare?: (pose: NoraAnimation) => Promise<boolean>;
};

function measureLane(root: HTMLElement) {
  const zone = root.closest('.nora-zone');
  if (!zone || zone.hasAttribute('data-stationary')) return null;
  const bounds = zone.getBoundingClientRect();
  const rect = root.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  // Reserve the full sprite cell and the space above it used by seasonal hats.
  if (rect.top - rect.height * .125 < Math.max(headerBottom, bounds.top, 0) ||
      rect.bottom > Math.min(bounds.bottom, window.innerHeight) || !rect.width) return null;
  const homeX = rect.left + rect.width / 2;
  const left = Math.max(bounds.left, 0) + rect.width / 2 + 4;
  const right = Math.min(bounds.right, width) - rect.width / 2;
  if (homeX < left || homeX > right) return null;
  return { homeX, left, right };
}

function transform(point: Point) {
  return `translate3d(${point.x}px, ${point.y}px, 0)`;
}

export function useNoraExploration({ enabled, scope, mover, root, request, prepare = loadNoraAnimation }: Options) {
  const [motion, setMotion] = useState<MotionStep | null>(null);
  const run = useRef<((kind: TripKind) => void) | null>(null);
  const consumed = useRef<Options['request']>(null);
  const schedule = useRef({ scope, due: Date.now() + noraTiming.entry });

  useLayoutEffect(() => {
    setMotion(null);
    if (schedule.current.scope !== scope) schedule.current = { scope, due: Date.now() + noraTiming.entry };
    const node = mover.current;
    if (!enabled || !node || !root.current || !node.animate) return;

    let generation = 0;
    let busy = false;
    let finishTimer = 0;
    let scheduled = 0;
    let animation: Animation | null = null;
    let position = home;
    let activeDestination = home;
    let geometryFrame = 0;
    let returning = false;
    let lastInput = -Infinity;
    let cooldownUntil = Date.now() + noraTiming.interactionCooldown;

    const reset = () => {
      generation++;
      busy = false;
      returning = false;
      window.clearTimeout(finishTimer);
      if (animation) {
        animation.onfinish = null;
        animation.cancel();
        animation = null;
      }
      node.style.removeProperty('transform');
      position = home;
      activeDestination = home;
      setMotion(null);
    };

    const returnFromCurrentPosition = () => {
      if (returning) return;
      if (!animation && position === home) { reset(); return; }
      const cssTransform = getComputedStyle(node).transform;
      const matrix = cssTransform && cssTransform !== 'none' && typeof DOMMatrixReadOnly !== 'undefined'
        ? new DOMMatrixReadOnly(cssTransform) : null;
      const current = matrix ? { x: matrix.m41, y: matrix.m42 } : position;
      const lane = root.current && measureLane(root.current);
      if (!lane || Math.abs(current.x) < 1 || lane.homeX + current.x < lane.left ||
          lane.homeX + current.x > lane.right) { reset(); return; }
      reset();
      busy = true;
      returning = true;
      position = current;
      const duration = travelTime(current, home, noraTiming.walkSpeed);
      setMotion({ behaviour: 'returning', animation: 'walking', facing: current.x > 0 ? 'left' : 'right',
        position: home, duration });
      const ticket = generation;
      animation = node.animate([{ transform: transform(current) }, { transform: transform(home) }],
        { duration, easing: 'linear', fill: 'forwards' });
      animation.onfinish = () => { if (ticket === generation) reset(); };
    };

    const play = async (requested: TripKind, explicit = false) => {
      if (busy || document.hidden || hasModal() || document.activeElement?.closest(controlSelector)) return;
      if (!explicit && (Date.now() < cooldownUntil || Date.now() - lastInput < noraTiming.recentInput)) return;
      const lane = root.current && measureLane(root.current);
      if (!lane) return;
      if (requested === 'peek') return;
      const distance = noraTiming.minDistance + Math.random() * (noraTiming.maxDistance - noraTiming.minDistance);
      const direction = lane.homeX - lane.left >= lane.right - lane.homeX ? -1 : 1;
      const target = safeTarget(lane.homeX, lane.left, lane.right, lane.homeX + direction * distance);
      if (!target) return;
      let steps = planNoraTrip(requested, target);
      if (!steps.length) return;

      const ticket = ++generation;
      busy = true;
      const sheets = [...new Set(steps.map((step) => step.animation))];
      const loaded = await Promise.all(sheets.map(prepare));
      if (ticket !== generation) return;
      const missing = sheets.filter((_, index) => !loaded[index]);
      if (missing.some((name) => name === 'walking' || name === 'running') || document.hidden || hasModal() ||
          document.activeElement?.closest(controlSelector)) {
        reset();
        return;
      }
      steps = steps.filter((step) => !missing.includes(step.animation));

      cooldownUntil = Date.now() + noraTiming.interactionCooldown;
      const next = (index: number) => {
        if (ticket !== generation) return;
        const step = steps[index];
        if (!step) {
          reset();
          return;
        }
        const currentLane = root.current && measureLane(root.current);
        const pathEnds = [position.x, step.position.x].map((x) => lane.homeX + x);
        if (!currentLane || Math.abs(currentLane.homeX - lane.homeX) > 1 ||
            pathEnds.some((x) => x < currentLane.left || x > currentLane.right)) {
          reset();
          return;
        }
        setMotion(step);
        activeDestination = step.position;
        const moved = step.position.x !== position.x || step.position.y !== position.y;
        if (!moved) {
          finishTimer = window.setTimeout(() => next(index + 1), step.duration);
          return;
        }
        animation = node.animate([transform(position), transform(step.position)].map((value) => ({ transform: value })),
          { duration: step.duration, easing: 'linear', fill: 'forwards' });
        animation.onfinish = () => {
          if (ticket !== generation) return;
          node.style.transform = transform(step.position);
          animation?.cancel();
          animation = null;
          position = step.position;
          next(index + 1);
        };
      };
      next(0);
    };

    const opportunity = () => {
      void play(Math.random() < .2 ? 'play' : 'explore');
      const delay = explorationDelay();
      schedule.current.due = Date.now() + delay;
      scheduled = window.setTimeout(opportunity, delay);
    };
    const untilNext = schedule.current.due - Date.now();
    const delay = untilNext > 0 ? untilNext : explorationDelay();
    schedule.current.due = Date.now() + delay;
    scheduled = window.setTimeout(opportunity, delay);
    run.current = (requested) => {
      void play(requested, true);
    };

    const activity = (event?: Event) => {
      lastInput = Date.now();
      cooldownUntil = lastInput + noraTiming.interactionCooldown;
      if (event?.target instanceof Element && event.target.closest('.nora-pet')) return;
      if (busy) returnFromCurrentPosition();
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest(controlSelector)) activity();
    };
    const geometryChanged = () => {
      if (!busy || geometryFrame) return;
      geometryFrame = window.requestAnimationFrame(() => {
        geometryFrame = 0;
        if (!busy) return;
        const lane = root.current && measureLane(root.current);
        if (!lane || [position.x, activeDestination.x].some((x) => lane.homeX + x < lane.left ||
            lane.homeX + x > lane.right)) reset();
      });
    };
    const main = document.getElementById('public-main');
    const zone = root.current.closest('.nora-zone');
    const watched = [main, zone].filter((element): element is Element => Boolean(element));
    const dimensions = (element: Element) => {
      const { width, height } = element.getBoundingClientRect();
      return `${Math.round(width)}:${Math.round(height)}`;
    };
    const sizes = new Map(watched.map((element) => [element, dimensions(element)]));
    const geometry = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const size = dimensions(target);
        if (size !== sizes.get(target)) geometryChanged();
        sizes.set(target, size);
      }
    });
    watched.forEach((element) => geometry?.observe(element));
    window.addEventListener('resize', geometryChanged);
    window.addEventListener('scroll', geometryChanged, { passive: true });
    window.addEventListener('keydown', activity);
    window.addEventListener('pointerdown', activity, { passive: true });
    document.addEventListener('focusin', focus);

    return () => {
      reset();
      run.current = null;
      window.clearTimeout(scheduled);
      window.cancelAnimationFrame(geometryFrame);
      geometry?.disconnect();
      window.removeEventListener('resize', geometryChanged);
      window.removeEventListener('scroll', geometryChanged);
      window.removeEventListener('keydown', activity);
      window.removeEventListener('pointerdown', activity);
      document.removeEventListener('focusin', focus);
    };
  }, [enabled, mover, root, scope, prepare]);

  useEffect(() => {
    if (!request || consumed.current === request) return;
    consumed.current = request;
    if (request.scope === scope) run.current?.(request.kind);
  }, [request, scope]);

  return enabled ? motion : null;
}

