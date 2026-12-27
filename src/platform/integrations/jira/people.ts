import type { Person } from '../contract/issues.js';
import type { JiraClient } from './client.js';
import type { JiraUser } from './types.js';

type FoundUser = JiraUser & { active?: boolean; accountType?: string };

// How many JIRA looks at in a search before leaving out who can't be
// assigned: it filters after cutting, so it's more than what's shown.
const LOOKED_AT = 100;
// How many accounts one read asks for, within a URL's length.
const BULK = 50;

// Without the applications, which JIRA also lets be assigned, nor who left.
const isPerson = (user: FoundUser) => user.active !== false && (user.accountType ?? 'atlassian') === 'atlassian';
const personOf = (user: FoundUser): Person => ({ id: user.accountId, name: user.displayName ?? user.accountId });

export const byName = (people: Person[]): Person[] => [...people].sort((a, b) => a.name.localeCompare(b.name, 'es'));

const assignable = (client: JiraClient, project: string, filter: Record<string, string>) =>
  client.request<FoundUser[]>('GET', `/rest/api/3/user/assignable/search?${new URLSearchParams({ project, ...filter })}`);

// The people an issue of the project can be assigned to whose name (or
// e-mail) starts like `query`, up to `first`: one read, never the whole
// project, which can have a thousand.
export async function findAssignable(client: JiraClient, project: string, query: string, first: number): Promise<Person[]> {
  const users = await assignable(client, project, { query, maxResults: String(LOOKED_AT) });

  return byName(users.filter(isPerson).map(personOf)).slice(0, first);
}

// That account, if an issue of the project can be assigned to it.
export async function assignablePerson(client: JiraClient, project: string, accountId: string): Promise<Person | null> {
  const users = await assignable(client, project, { accountId });
  const user = users.find((u) => u.accountId === accountId && isPerson(u));

  return user ? personOf(user) : null;
}

// Who those accounts are, by name.
export async function peopleOfAccounts(client: JiraClient, accountIds: string[]): Promise<Person[]> {
  const batches = Array.from({ length: Math.ceil(accountIds.length / BULK) }, (_, i) => accountIds.slice(i * BULK, (i + 1) * BULK));
  const pages = await Promise.all(
    batches.map((ids) => {
      const query = new URLSearchParams([['maxResults', String(BULK)], ...ids.map((id) => ['accountId', id])]);

      return client.request<{ values: FoundUser[] }>('GET', `/rest/api/3/user/bulk?${query}`);
    }),
  );

  return byName(
    pages
      .flatMap((page) => page.values)
      .filter(isPerson)
      .map(personOf),
  );
}
