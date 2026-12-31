import type { CheckState } from '@platform/integrations/github/probe.js';

// When to ask again for something that may change outside ronin (#1293):
// soon where a change is likely or someone is looking, and each time later
// where nothing moves.

export const SOON_MS = 15_000;
// A repository's list, with its dashboard open.
export const VIEWED_MS = 30_000;
// What someone was working with, once they closed it or left: seldom, since
// coming back to it reads it again anyway.
export const WORKING_EVERY_MS = 30 * 60_000;
export const SLOW_MS = 5 * 60_000;
// One of the model's, however long it hasn't moved: an approval is never
// seen later than this (#1476). All of a repository's go in one query.
export const QUIET_MS = 60_000;
// While checks run, never later than this: they end once.
export const CHECKS_MS = 60_000;

// Checks still running long after they usually end are stuck, and wait as
// what doesn't move: this many times what the repository's take, and never
// said before a while; or, when nobody knows how long they take, a fixed one.
const STUCK_TIMES = 4;
const STUCK_LEAST_MS = 30 * 60_000;
export const STUCK_UNKNOWN_MS = 3 * 60 * 60_000;

// From a page open on it, a list that shows it, someone who was working with
// it a while ago and has it closed now, or nobody.
export type Viewed = 'page' | 'list' | 'working' | null;

// 15 s after something moved, then twice as long each time nothing did.
export const backoff = (quiet: number, max = QUIET_MS): number => Math.min(SOON_MS * 2 ** Math.min(quiet, 10), max);

export interface Waiting {
  // How many times in a row nothing had moved.
  quiet: number;
  viewed: Viewed;
  checks: CheckState;
  // When its checks started, and how long the repository's usually take.
  checksSince: number | null;
  typicalMs: number | null;
}

// A repository's checks that take 8 minutes aren't asked every 15 s from
// the first one: a few times before, and often around when they end.
function checksWait({ quiet, checksSince, typicalMs }: Waiting, now: number): number {
  if (checksSince === null || typicalMs === null) return backoff(quiet, CHECKS_MS);

  const elapsed = now - checksSince;
  const near = typicalMs * 0.8;
  if (elapsed < near) return Math.max(SOON_MS, Math.min(near - elapsed, CHECKS_MS));

  return elapsed < typicalMs * 1.5 ? SOON_MS : CHECKS_MS;
}

export function stuck({ checksSince, typicalMs }: Pick<Waiting, 'checksSince' | 'typicalMs'>, now: number): boolean {
  if (checksSince === null) return false;

  return now - checksSince > (typicalMs === null ? STUCK_UNKNOWN_MS : Math.max(typicalMs * STUCK_TIMES, STUCK_LEAST_MS));
}

// One in an open list waits as any other (#1580): the repository's own list,
// asked for every 30 s, says what moves in it, and its checks have their pace.
export function nextLook(waiting: Waiting, now: number): number {
  if (waiting.viewed === 'working') return WORKING_EVERY_MS;

  const own = waiting.checks === 'pending' && !stuck(waiting, now) ? checksWait(waiting, now) : backoff(waiting.quiet);

  return waiting.viewed === 'page' ? Math.min(own, SOON_MS) : own;
}
