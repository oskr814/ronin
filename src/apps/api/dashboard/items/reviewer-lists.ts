import type { CodeIntegration, ProjectRef, ProjectTeam } from '@platform/integrations/contract/code.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { inLane } from '@platform/integrations/github/lanes.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';

// Whom a review can be asked of in each repo, kept in the base: who is in its
// team, the first people of the repository and its teams. A team changes
// every few months, so once read it's served at once, also after a restart
// and while the integration doesn't answer, and read again behind it when
// it's a day old.

const DAY_MS = 24 * 60 * 60_000;
// One that came empty may be a permission the token didn't have yet.
const EMPTY_MS = 60 * 60_000;
// After a read that failed, if the integration doesn't say until when.
const RETRY_MS = 10 * 60_000;

export type ReviewerCode = { code: Pick<CodeIntegration, 'teamMembers' | 'projectTeams' | 'findReviewers'>; project: ProjectRef };

interface Asked<T> {
  repo: string;
  kind: 'members' | 'people' | 'teams';
  name?: string;
  read: () => Promise<T[]>;
}

// The reads under way, and until when the failed ones wait.
const reading = new Map<string, Promise<unknown[]>>();
const retryAt = new Map<string, number>();
// How many reads of each list were kept, to notice one that ended in between.
const kepts = new Map<string, number>();

export function forgetReviewerReads(): void {
  reading.clear();
  retryAt.clear();
  kepts.clear();
}

async function kept<T>({ repo, kind, name = '', read }: Asked<T>): Promise<T[]> {
  const db = getDb();
  const key = JSON.stringify([repo, kind, name]);
  const find = () =>
    db.selectFrom('reviewer_lists').select(['list', 'read_at']).where('repo', '=', repo).where('kind', '=', kind).where('name', '=', name).executeTakeFirst();

  const before = kepts.get(key);
  let row = await find();

  // A read that was kept meanwhile isn't under way anymore, and this row may
  // be the one from before it: it would be read again for nothing.
  if (kepts.get(key) !== before) row = await find();

  const readNow = (): Promise<T[]> => {
    const under = reading.get(key) as Promise<T[]> | undefined;
    if (under) return under;

    const pending = (async () => {
      const list = await read();
      const values = { list: JSON.stringify(list), read_at: new Date().toISOString() };
      await db
        .insertInto('reviewer_lists')
        .values({ repo, kind, name, ...values })
        .onConflict((oc) => oc.columns(['repo', 'kind', 'name']).doUpdateSet(values))
        .execute();
      kepts.set(key, (kepts.get(key) ?? 0) + 1);

      return list;
    })().finally(() => reading.delete(key));
    reading.set(key, pending);

    return pending;
  };

  if (!row) return readNow();

  const due = Date.now() - new Date(row.read_at).getTime() >= (row.list.length ? DAY_MS : EMPTY_MS) && Date.now() >= (retryAt.get(key) ?? 0);
  if (due) {
    inLane('background', readNow).catch((error: unknown) => {
      const until = isIntegrationError(error) ? error.resetAt?.getTime() : undefined;
      retryAt.set(key, until ?? Date.now() + RETRY_MS);
      log.error(`${repo}: no se pudo volver a leer a quién pedirle una review, queda la lista anterior`, error);
    });
  }

  return row.list as T[];
}

const logins = (people: Array<{ login?: string }>): string[] => people.flatMap((p) => p.login ?? []);

// Null where the integration has no teams.
export async function membersOf(repo: string, { code, project }: ReviewerCode, team: string): Promise<string[] | null> {
  if (!code.teamMembers) return null;

  return kept({ repo, kind: 'members', name: team, read: async () => logins(await code.teamMembers!(project, team)) });
}

export const peopleOf = (repo: string, { code, project }: ReviewerCode): Promise<string[]> =>
  kept({ repo, kind: 'people', read: async () => logins((await code.findReviewers?.(project, '')) ?? []) });

export const teamsOf = (repo: string, { code, project }: ReviewerCode): Promise<ProjectTeam[]> =>
  kept({ repo, kind: 'teams', read: async () => (await code.projectTeams?.(project)) ?? [] });
