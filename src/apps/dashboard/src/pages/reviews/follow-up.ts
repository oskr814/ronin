import type { Icon as Mark } from '@apps/dashboard/src/lib/ReviewMark.js';
import { names, type OwnReview } from './model.js';

// Following up on one's own pull requests: what can be done for each one
// that waits for someone, and whether it's worth doing now.

const DAY = 24 * 60 * 60_000;

export interface FollowUp {
  r: OwnReview;
  decision: 'remind' | 'ask-again';
  icon: Extract<Mark, 'waiting' | 'changes'>;
  text: string;
  // Chosen from the start; `why` it isn't, when it isn't.
  on: boolean;
  why?: string;
}

export function followUpOf(r: OwnReview, now: number): FollowUp | null {
  if (r.state === 'waiting' && r.who.length) {
    const late = now - Date.parse(r.since) >= DAY;

    return { r, decision: 'remind', icon: 'waiting', text: `Recordar a ${names(r.who)}`, on: late, ...(late ? {} : { why: 'pedida hace menos de un día' }) };
  }
  if (r.state === 'changes')
    return {
      r,
      decision: 'ask-again',
      icon: 'changes',
      text: `Volver a pedir review a ${names(r.who)}`,
      on: r.moved === true,
      ...(r.moved ? {} : { why: 'sin commits nuevos desde su review' }),
    };

  return null;
}

// The ones reminded from this browser within the day, by their id: the list
// doesn't read the comments. The server is who refuses a second one.
const KEY = 'ronin-reminded';
type Sent = Record<string, number>;

function read(): Sent {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Sent;
  } catch {
    return {};
  }
}

export const remindedNow = (now: number): string[] =>
  Object.entries(read())
    .filter(([, at]) => now - at < DAY)
    .map(([id]) => id);

export function noteReminded(ids: string[], now: number): void {
  const kept = Object.entries(read()).filter(([, at]) => now - at < DAY);
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...kept, ...ids.map((id) => [id, now] as const)])));
}
