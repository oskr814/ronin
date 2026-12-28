import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok, type Snapshot } from '@apps/dashboard/src/api.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// Whom the review of a pull request is asked of (ReviewerPicker.tsx): the
// ones proposed, how loaded each one is, and what's sent.

export interface Choices {
  // Who worked on that code, as the integration says.
  knows: string[];
  // The first ones that match what's searched.
  people: string[];
  teams: string[];
}

// A team goes among the names as the server takes it.
const TEAM = 'team:';
export const asTeam = (slug: string) => `${TEAM}${slug}`;
export const isTeam = (name: string) => name.startsWith(TEAM);
export const shown = (name: string) => (isTeam(name) ? name.slice(TEAM.length) : name);

const PROPOSED = 3;
// From this many waiting, the server says they need attention (items/reviews.ts, BUSY).
export const FULL = 4;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const has = (names: string[], name: string) => names.some((n) => same(n, name));
const unique = (names: string[]) => names.filter((name, i) => names.findIndex((n) => same(n, name)) === i);

export const loadOf = (loads: Record<string, number>, name: string) => Object.entries(loads).find(([n]) => same(n, name))?.[1] ?? 0;

// Proposed without searching: who knows that code, and then who takes part in
// the repository's reviews, the least loaded first. Never just anybody: in a
// big organization that would be a stranger.
export function proposed({ knows, reviewing, loads, not }: { knows: string[]; reviewing: string[]; loads: Record<string, number>; not: string[] }): string[] {
  const byLoad = [...reviewing].sort((a, b) => loadOf(loads, a) - loadOf(loads, b));

  return unique([...knows, ...byLoad])
    .filter((name) => !has(not, name))
    .slice(0, PROPOSED);
}

// Chosen from the start: who knows that code, unless they have too many.
export const firstChoice = (knows: string[], shown: string[], loads: Record<string, number>): string[] =>
  shown.filter((name) => has(knows, name) && loadOf(loads, name) < FULL).slice(0, 1);

export function askLabel(names: string[]): string {
  if (!names.length) return 'Elige a alguien';

  if (names.length <= 2) return `Pedir a ${names.map(shown).join(' y ')}`;

  return `Pedir a ${names.length} ${names.some(isTeam) ? 'revisores' : 'personas'}`;
}

export const loadText = (n: number) => (n ? `${n} ${n === 1 ? 'review pendiente' : 'reviews pendientes'}` : 'Sin reviews pendientes');

export function useChoices(item: string, q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['reviewers', item, q],
    queryFn: async (): Promise<Choices> => (await ok(client.api.items[':id'].reviewers.$get({ param: itemParam(item), query: { q } }))) as Choices,
    enabled,
    staleTime: 5 * 60_000,
    placeholderData: (previous) => previous,
  });
}

export const reviewingIn = (reviews: Snapshot['reviews'], repo: string) => reviews?.repos.find((r) => r.repo === repo)?.people ?? [];

// The pull requests whose reviewers are being changed, asked for from Acciones.
const changing = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function changeReviewers(item: string, on: boolean): void {
  if (on) changing.add(item);
  else changing.delete(item);
  for (const fn of listeners) fn();
}

export const useChangingReviewers = (item: string) => useSyncExternalStore(subscribe, () => changing.has(item));
