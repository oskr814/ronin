import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { ReviewFailure } from '@platform/state/local-state.js';

// When the automatic review of someone else's PR is tried again after it
// fails (#1627). Without this it ran on every tick, for as long as it kept
// failing, spending quota each time it got as far as the agent.

const MINUTE = 60_000;
// After each failure on the same commit; past the last one, no more.
const WAITS = [15 * MINUTE, 60 * MINUTE, 240 * MINUTE];
const OUTSIDE_WAIT = 60 * MINUTE;

// What isn't the review's nor the commit's: a credential that stopped
// working, or a limit of the integration. It works again once that's fixed,
// however long it takes, so it doesn't count.
const isOutside = (error: unknown) => isIntegrationError(error, 'unauthorized') || isIntegrationError(error, 'rate_limited');

export function afterFailure(before: ReviewFailure | undefined, sha: string, error: unknown, now = Date.now()): ReviewFailure {
  const attempts = before?.sha === sha ? before.attempts : 0;
  if (isOutside(error)) return { sha, attempts, until: new Date(now + OUTSIDE_WAIT).toISOString() };

  const wait = WAITS[attempts];

  return { sha, attempts: attempts + 1, until: wait === undefined ? null : new Date(now + wait).toISOString() };
}

// Whether the review of that head has to wait: a new commit doesn't.
export function reviewWaits(failure: ReviewFailure | undefined, head: string, now = Date.now()): boolean {
  if (failure?.sha !== head) return false;

  return failure.until === null || Date.parse(failure.until) > now;
}

// For the PR's status.
export function failureStatus(failure: ReviewFailure, now = Date.now()): string {
  if (failure.until === null) return `La review falló ${failure.attempts} veces: no se vuelve a intentar en este commit`;

  const minutes = Math.max(1, Math.round((Date.parse(failure.until) - now) / MINUTE));

  return `La review falló: se vuelve a intentar en ${minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`}`;
}
