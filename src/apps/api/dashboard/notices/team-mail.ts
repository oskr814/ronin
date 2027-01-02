import type { RepoEntry } from '@platform/agents/repo-context.js';
import { eventsOf, type NotifyEvent } from '@platform/notify/notifications.js';
import { saveTeamMail } from '@domains/access/profile.js';
import type { Member } from '@domains/access/types.js';
import { TEAM_KINDS, type TeamKind } from './kinds.js';

// The team's notices by email (#174), chosen here by kind (#1197). Each
// repository still keeps its own, so what someone had chosen before goes on
// as it was until they change it.

const EVENTS: Record<TeamKind, NotifyEvent[]> = {
  request: ['pedido-equipo', 'pedido-revisar', 'pedido-prioritario'],
  meeting: ['reunion'],
  others: ['bloqueo'],
};

export type TeamMail = Record<TeamKind, 'on' | 'some' | 'off'>;

// `entries`: the repositories they get the team's of.
export function teamMailOf(member: Member | undefined, entries: RepoEntry[]): TeamMail {
  const chosen = entries.map((entry) => eventsOf(member ?? {}, entry.productRepo, entry));
  const stateOf = (kind: TeamKind) => {
    const all = EVENTS[kind];
    if (chosen.length && chosen.every((events) => all.every((event) => events.includes(event)))) return 'on';

    return chosen.some((events) => all.some((event) => events.includes(event))) ? 'some' : 'off';
  };

  return Object.fromEntries(TEAM_KINDS.map((kind) => [kind, stateOf(kind)])) as TeamMail;
}

export const chooseTeamMail = (login: string, entries: RepoEntry[], kind: TeamKind, on: boolean) =>
  saveTeamMail(login, entries, (_, before) => {
    const others = before.filter((event) => !EVENTS[kind].includes(event));

    return on ? [...others, ...EVENTS[kind]] : others;
  });

// Left out, none of its emails; back in, the same as from the rest.
export async function chooseMailRepo(login: string, member: Member | undefined, entry: RepoEntry, others: RepoEntry[], on: boolean): Promise<void> {
  const mail = teamMailOf(member, others);
  const events = TEAM_KINDS.filter((kind) => mail[kind] !== 'off').flatMap((kind) => EVENTS[kind]);

  await saveTeamMail(login, [entry], () => (on ? events : []));
}
