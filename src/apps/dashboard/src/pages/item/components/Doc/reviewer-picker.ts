import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { client, ok, type Snapshot } from '@apps/dashboard/src/api.js';
import { hhmm } from '@apps/dashboard/src/lib/format.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// Whom the review of a pull request is asked of (ReviewerPicker.tsx): the
// ones proposed, how loaded each one is, and what's sent.

export interface Choices {
  // Who worked on that code, as the integration says.
  knows: string[];
  // The first ones that match what's searched.
  people: string[];
  teams: string[];
  // Who reviews this repository (Ajustes → its page), if it has a team that can be read. Only without a search.
  team?: string[];
  // The integration's limit was hit: until when only what's kept is searched.
  limitedUntil?: string;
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

const leastFirst = (names: string[], loads: Record<string, number>) => [...names].sort((a, b) => loadOf(loads, a) - loadOf(loads, b));

interface Proposing {
  knows: string[];
  reviewing: string[];
  team?: string[] | undefined;
  loads: Record<string, number>;
  not: string[];
}

// Proposed without searching: who knows that code, and then who takes part in
// the repository's reviews, the least loaded first. Never just anybody: in a
// big organization that would be a stranger. With a team, only its people.
export function proposed({ knows, reviewing, team, loads, not }: Proposing): string[] {
  const first = team ? knows.filter((name) => has(team, name)) : knows;

  return unique([...first, ...leastFirst(team ?? reviewing, loads)])
    .filter((name) => !has(not, name))
    .slice(0, PROPOSED);
}

interface Searching {
  text: string;
  // What the server found, and the repository's team.
  found: Choices | undefined;
  team: string[] | undefined;
  loads: Record<string, number>;
  // The ones already there, and whoever asks.
  not: string[];
  me: string;
}

// What the search lists. With a team, its people until something is written;
// then whoever matches, theirs first and the rest apart (`outside`).
export function searched({ text, found, team, loads, not, me }: Searching): { names: string[]; outside: string[] } {
  const left = (names: string[]) => unique(names).filter((name) => !has(not, name));
  const people = found?.people ?? [];
  const teams = (found?.teams ?? []).map(asTeam);
  if (!team) return { names: left([...people, ...teams]), outside: [] };
  if (!text) return { names: left(leastFirst(team, loads)).filter((name) => !same(name, me)), outside: [] };

  const matching = team.filter((name) => name.toLowerCase().includes(text.toLowerCase()) || has(people, name));

  return { names: left([...matching, ...teams]), outside: left(people.filter((name) => !has(team, name))) };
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
    // What was said without the integration is asked again once it answers.
    staleTime: ({ state }) => (state.data?.limitedUntil ? Math.max(0, Date.parse(state.data.limitedUntil) - state.dataUpdatedAt) : 5 * 60_000),
    placeholderData: (previous) => previous,
  });
}

// «La búsqueda fuera del equipo vuelve a las 15:42».
export const limitText = (until: string, team: boolean): string => `La búsqueda ${team ? 'fuera del equipo' : 'de más personas'} vuelve a las ${hhmm(until)}.`;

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
