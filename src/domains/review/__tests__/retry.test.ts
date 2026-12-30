import { describe, expect, it } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { ReviewFailure } from '@platform/state/local-state.js';
import { afterFailure, failureStatus, reviewWaits } from '../retry.js';

const NOW = Date.UTC(2026, 11, 30, 12);
const MINUTE = 60_000;
const failed = new Error('claude timed out');

// Every tick for a day, with a review that always fails: how many ran.
function runsInADay(error: unknown): { runs: number; failure: ReviewFailure | undefined } {
  let failure: ReviewFailure | undefined;
  let runs = 0;
  for (let now = NOW; now < NOW + 24 * 60 * MINUTE; now += 5 * MINUTE) {
    if (reviewWaits(failure, 'abc', now)) continue;

    runs++;
    failure = afterFailure(failure, 'abc', error, now);
  }

  return { runs, failure };
}

describe('the automatic review that fails (#1627)', () => {
  it('stops after four attempts on the same commit, waiting longer each time', () => {
    const { runs, failure } = runsInADay(failed);

    expect(runs).toBe(4);
    expect(failure).toEqual({ sha: 'abc', attempts: 4, until: null });
  });

  it('goes on once an hour, without counting, while a credential does not work', () => {
    const { runs, failure } = runsInADay(new IntegrationError('unauthorized', 'sin sesión'));

    expect(runs).toBe(24);
    expect(failure).toMatchObject({ attempts: 0, until: expect.any(String) });
  });

  it('starts over with a new commit', () => {
    const { failure } = runsInADay(failed);

    const waits = reviewWaits(failure, 'def', NOW);
    const next = afterFailure(failure, 'def', failed, NOW);

    expect(waits).toBe(false);
    expect(next).toEqual({ sha: 'def', attempts: 1, until: new Date(NOW + 15 * MINUTE).toISOString() });
  });

  it.each([
    [{ sha: 'abc', attempts: 1, until: new Date(NOW + 15 * MINUTE).toISOString() }, 'La review falló: se vuelve a intentar en 15 min'],
    [{ sha: 'abc', attempts: 3, until: new Date(NOW + 240 * MINUTE).toISOString() }, 'La review falló: se vuelve a intentar en 4 h'],
    [{ sha: 'abc', attempts: 4, until: null }, 'La review falló 4 veces: no se vuelve a intentar en este commit'],
  ])('says on the pull request what comes next (%#)', (failure, text) => {
    expect(failureStatus(failure, NOW)).toBe(text);
  });
});
