import { describe, expect, it } from 'vitest';
import { QUIET_MS, SOON_MS, STUCK_UNKNOWN_MS, WORKING_EVERY_MS, nextLook, type Waiting } from './cadence.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MINUTE = 60_000;
const waiting = (over: Partial<Waiting> = {}): Waiting => ({ quiet: 0, viewed: null, checks: 'success', checksSince: null, typicalMs: null, ...over });

describe('when to ask again (#1293)', () => {
  it('is soon after something moved, and later each time nothing does, up to a minute', () => {
    const waits = [0, 1, 2, 3, 4, 5, 50].map((quiet) => nextLook(waiting({ quiet }), NOW));

    expect(waits).toEqual([SOON_MS, 30_000, QUIET_MS, QUIET_MS, QUIET_MS, QUIET_MS, QUIET_MS]);
  });

  it('keeps the fast pace of the page someone has open, and not of what a list shows (#1580)', () => {
    const pace = (viewed: Waiting['viewed']) => nextLook(waiting({ quiet: 50, viewed }), NOW);

    expect([pace('page'), pace('list')]).toEqual([SOON_MS, QUIET_MS]);
  });

  it('a check that never ends stops counting as running (#1580)', () => {
    // Arrange
    const after = (ms: number, typicalMs: number | null) =>
      nextLook(waiting({ quiet: 50, viewed: 'list', checks: 'pending', checksSince: NOW - ms, typicalMs }), NOW);
    const weeks = 40 * 24 * 60 * MINUTE;

    // Act and assert
    expect([after(weeks, null), after(weeks, 8 * MINUTE)]).toEqual([QUIET_MS, QUIET_MS]);
    expect([after(STUCK_UNKNOWN_MS, null), after(20 * MINUTE, 2 * MINUTE)]).toEqual([MINUTE, MINUTE]);
  });

  it("asks more often near when the repository's checks usually end", () => {
    // Arrange: checks that usually take 8 minutes, near their end from 6:24.
    const after = (minutes: number) => nextLook(waiting({ quiet: 9, checks: 'pending', checksSince: NOW - minutes * MINUTE, typicalMs: 8 * MINUTE }), NOW);

    // Act and assert
    expect([after(1), after(6), after(7), after(10), after(20)]).toEqual([60_000, 24_000, SOON_MS, SOON_MS, 60_000]);
  });

  it('never lets checks wait long when nobody knows how long they take', () => {
    expect(nextLook(waiting({ quiet: 50, checks: 'pending' }), NOW)).toBe(60_000);
  });

  it('asks seldom for what someone was working with, whatever its checks do', () => {
    const waits = (['success', 'pending'] as const).map((checks) => nextLook(waiting({ checks, viewed: 'working' }), NOW));

    expect(waits).toEqual([WORKING_EVERY_MS, WORKING_EVERY_MS]);
  });
});
