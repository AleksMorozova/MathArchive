import { noraDuration, type NoraAnimation } from './noraAnimations';

export const noraTiming = {
  entry: 20_000,
  explorationMin: 45_000,
  explorationMax: 120_000,
  interactionCooldown: 15_000,
  recentInput: 2500,
  walkSpeed: 60,
  runSpeed: 125,
  maxTrip: 8000,
  minDistance: 30,
  maxDistance: 105,
  cursorRadius: 120,
  peekDuration: 2200
};

export type Point = { x: number; y: number };
export type TripKind = 'explore' | 'play' | 'peek' | 'cursor';
export type MotionStep = {
  behaviour: 'exploring' | 'walking' | 'running' | 'investigating' | 'peeking' | 'returning';
  animation: NoraAnimation;
  facing: 'left' | 'right';
  position: Point;
  duration: number;
  peekOffset?: number;
};
export const home: Point = { x: 0, y: 0 };

export function explorationDelay(random = Math.random) {
  return noraTiming.explorationMin + (noraTiming.explorationMax - noraTiming.explorationMin) * random();
}

export function travelTime(from: Point, to: Point, speed: number) {
  return Math.round(Math.hypot(to.x - from.x, to.y - from.y) / speed * 1000);
}

export function planNoraTrip(kind: TripKind, target: Point, peekOffset?: number): MotionStep[] {
  const distance = Math.hypot(target.x, target.y);
  if (distance < noraTiming.minDistance) return [];

  const facing = target.x < 0 ? 'left' : 'right';
  const returning = facing === 'left' ? 'right' : 'left';
  const running = kind === 'play';
  const steps: MotionStep[] = [];
  if (!running && kind !== 'peek') steps.push({
    behaviour: 'exploring', animation: 'turning', facing, position: home, duration: noraDuration('turning')
  });
  steps.push({
    behaviour: running ? 'running' : 'walking', animation: running ? 'running' : 'walking',
    facing, position: target, duration: travelTime(home, target, running ? noraTiming.runSpeed : noraTiming.walkSpeed)
  });
  if (!running) steps.push({
    behaviour: kind === 'peek' ? 'peeking' : 'investigating',
    animation: kind === 'peek' ? 'peeking' : 'curious', facing: kind === 'peek' ? 'right' : facing,
    position: target, duration: kind === 'peek' ? noraTiming.peekDuration : noraDuration('curious'), peekOffset
  });
  steps.push({
    behaviour: 'returning', animation: 'walking', facing: returning, position: home,
    duration: travelTime(target, home, noraTiming.walkSpeed)
  });
  return steps.reduce((total, step) => total + step.duration, 0) <= noraTiming.maxTrip ? steps : [];
}

export function safeTarget(homeX: number, left: number, right: number, preferredX: number): Point | null {
  if (left > right || homeX < left || homeX > right) return null;
  const min = Math.max(left, homeX - noraTiming.maxDistance);
  const max = Math.min(right, homeX + noraTiming.maxDistance);
  const x = Math.max(min, Math.min(max, preferredX)) - homeX;
  return Math.abs(x) >= noraTiming.minDistance ? { x, y: 0 } : null;
}
