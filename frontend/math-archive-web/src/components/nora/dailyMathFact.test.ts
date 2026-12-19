import { expect, it } from 'vitest';
import { dailyMathFact } from './dailyMathFact';

it('selects a stable local-day fact and optional challenge', () => {
  const daytime = dailyMathFact(new Date(2026, 11, 19, 9));
  expect(dailyMathFact(new Date(2026, 11, 19, 23))).toEqual(daytime);
  expect(dailyMathFact(new Date(2026, 11, 20, 0))).not.toEqual(daytime);
  expect(daytime.solution).not.toBe('');
});
