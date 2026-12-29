import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { membersOf } from './reviewer-lists.js';

// Who is in the team that reviews each repository (Ajustes → its page), for
// the load of Reviews. Read in the background, as team-asks.ts: the snapshot
// takes what's known, and the next one brings the rest.

const TTL_MS = 10 * 60_000;

interface Known {
  at: number;
  // Null when it can't be read: then there's no team to go by.
  people: string[] | null;
  reading: boolean;
}

const known = new Map<string, Known>();

export function forgetReviewTeams(): void {
  known.clear();
}

// From the list kept in the base, which asks the integration once a day.
const read = async (repo: string, team: string): Promise<string[] | null> => membersOf(repo, await codeOf(repo), team);

// Each repository's people, only of the ones with a team that could be read.
export function reviewTeams(entries: Array<Pick<RepoEntry, 'productRepo' | 'reviewers'>>, now = Date.now()): Map<string, string[]> {
  const teams = new Map<string, string[]>();

  for (const { productRepo: repo, reviewers } of entries) {
    if (!reviewers) continue;

    const key = `${repo.toLowerCase()} ${reviewers.team}`;
    const last = known.get(key) ?? { at: 0, people: null, reading: false };
    if (last.people) teams.set(repo, last.people);
    if (last.reading || now - last.at < TTL_MS) continue;

    known.set(key, { ...last, reading: true });
    read(repo, reviewers.team).then(
      (people) => known.set(key, { at: Date.now(), people, reading: false }),
      (error: unknown) => {
        log.error(`${repo}: no se pudo leer el equipo ${reviewers.team} para contar su carga`, error);
        known.set(key, { ...last, at: Date.now(), reading: false });
      },
    );
  }

  return teams;
}
