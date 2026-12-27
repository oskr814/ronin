import { expect, it } from 'vitest';
import { ago, since } from './time.js';

const MIN = 60_000;

it('says how long ago as a phrase, also when it just happened', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');

  expect([0, 5 * MIN, 3 * 60 * MIN, 50 * 60 * MIN].map(since)).toEqual(['hace un momento', 'hace 5m', 'hace 3h', 'hace 2d']);
  expect(ago('2026-12-27T11:59:50Z', now)).toBe('hace un momento');
  expect(ago(null, now)).toBe('');
});
