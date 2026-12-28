import { IntegrationError } from '../contract/errors.js';

// GitHub's secondary limit: too many calls at once, whatever is left of the
// hour. It's the token's, and calling meanwhile makes it last longer, so
// once an answer says it, no client of this process with that token calls
// GitHub until it's over. Each process learns it by its own.

// Without Retry-After: GitHub asks to wait at least a minute, and longer
// each time it's hit again right after.
const FIRST_MS = 60_000;
const LONGEST_MS = 15 * 60_000;

// Read by a person as is; GitHub's own words go to the log, as the cause.
export const SECONDARY_LIMIT_TEXT = 'GitHub limitó las consultas por unos minutos: se puede volver a intentar después';

interface Pause {
  until: number;
  // How many in a row, with no answer between them.
  hits: number;
}

const pauses = new Map<string, Pause>();

export function secondaryLimitError(until: Date, cause?: string): IntegrationError {
  return new IntegrationError('rate_limited', SECONDARY_LIMIT_TEXT, { resetAt: until, ...(cause ? { cause } : {}) });
}

// Until when the calls with `key` wait, or null.
export function pausedUntil(key: string, now: Date): Date | null {
  const pause = pauses.get(key);

  return pause && pause.until > now.getTime() ? new Date(pause.until) : null;
}

// An answer refused with the limit. The ones already on their way when it
// was hit are the same hit, not another.
export function pauseCalls(key: string, now: Date, retryAfterMs?: number): Date {
  const known = pauses.get(key);
  const same = known !== undefined && known.until > now.getTime();
  const hits = same ? known.hits : (known?.hits ?? 0) + 1;
  const asked = now.getTime() + (retryAfterMs ?? Math.min(FIRST_MS * 2 ** (hits - 1), LONGEST_MS));
  const until = same ? Math.max(known.until, retryAfterMs === undefined ? 0 : asked) : asked;
  pauses.set(key, { until, hits });

  return new Date(until);
}

// GitHub answered, and not one sent before the pause.
export function callsAnswered(key: string, now: Date): void {
  if (!pausedUntil(key, now)) pauses.delete(key);
}
