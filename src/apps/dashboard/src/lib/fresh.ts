import { useEffect } from 'react';
import { jsonFetch } from '@ui/api-client.js';
import { reloadOnce } from '../shell/lazy.js';

// A page opened before an update runs the code it was opened with (#1499).
// Every answer of the API carries a fingerprint of the page's files
// (apps/api/http/static.ts): once it changes, the page loads again by
// itself, at a moment when nobody notices and nothing is lost. That is with
// nothing half written or on its way, and with the tab out of sight, on
// going to another page, or after a while without touching it.

const HEADER = 'X-Dashboard-Version';
const QUIET_MS = 30_000;

let version: string | null = null;
// Where the person was when the new version was seen: null while there's none.
let staleAt: string | null = null;
let touchedAt = 0;
// The page where a field was changed: it may be a form not saved yet.
let changedOn: string | null = null;
// Changes on their way to the server: a message with its files.
let sending = 0;
let beforeReload: () => void = () => {};

// What would be lost: each place that keeps something written says so.
const holds = new Set<() => boolean>();

export function holdReload(check: () => boolean): () => void {
  holds.add(check);

  return () => void holds.delete(check);
}

// The same, for what a component keeps: files attached, answers picked.
export function useHoldReload(on: boolean): void {
  useEffect(() => (on ? holdReload(() => true) : undefined), [on]);
}

function unsaved(): boolean {
  if (sending > 0 || changedOn === location.pathname) return true;
  if (document.querySelector('.scrim')) return true;
  if ([...document.querySelectorAll('textarea')].some((area) => area.value.trim())) return true;

  return [...holds].some((held) => held());
}

const unnoticed = () => document.hidden || location.pathname !== staleAt || Date.now() - touchedAt >= QUIET_MS;

function reloadIfFree(): void {
  if (staleAt === null || unsaved() || !unnoticed()) return;

  reloadOnce(() => {
    beforeReload();
    location.reload();
  });
}

function seen(response: Response): void {
  const now = response.headers?.get(HEADER);
  if (!now) return;

  version ??= now;
  if (now !== version) staleAt ??= location.pathname;
  reloadIfFree();
}

// Every request of the dashboard to its API goes through here.
export async function watched(method: string | undefined, asked: Promise<Response>): Promise<Response> {
  const change = method !== undefined && method !== 'GET';
  if (change) sending++;
  let response: Response;
  try {
    response = await asked;
  } finally {
    if (change) sending--;
  }
  seen(response);

  return response;
}

// The same, under Hono's client.
export const jsonApiFetch: typeof fetch = (input, init) => watched(init?.method, jsonFetch(input, init));

export const apiFetch = (path: string, init?: RequestInit) => watched(init?.method, fetch(path, init));

// `keep`: what the page writes down to be as it was once it loads again.
export function watchFresh(keep: () => void): () => void {
  beforeReload = keep;
  const touched = () => {
    touchedAt = Date.now();
  };
  const edited = (event: Event) => {
    touched();
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) changedOn = location.pathname;
  };
  const on: Array<[string, (event: Event) => void]> = [
    ['pointerdown', touched],
    ['keydown', touched],
    ['wheel', touched],
    ['touchmove', touched],
    ['input', edited],
    ['change', edited],
    ['visibilitychange', reloadIfFree],
  ];
  touched();
  for (const [name, listener] of on) document.addEventListener(name, listener, { capture: true, passive: true });

  return () => {
    for (const [name, listener] of on) document.removeEventListener(name, listener, { capture: true });
  };
}
