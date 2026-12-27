import { expect, it } from 'vitest';
import { JiraClient, type JiraTransport } from './client.js';
import { jiraTeam, jiraTeams, teamPeople } from './teams.js';

type Answer = { status?: number; body: unknown };

const IDS = { data: { tenantContexts: [{ cloudId: 'cloud-1', orgId: 'org-1' }] } };

function atlassian(answer: (method: string, url: URL, body: any) => Answer) {
  const asked: string[] = [];
  const transport: JiraTransport = async (method, path, body) => {
    const url = new URL(path, 'https://x.atlassian.net');
    asked.push(`${method} ${url.pathname}`);
    const { status = 200, body: said } = url.pathname === '/gateway/api/graphql' ? { body: IDS } : answer(method, url, body);
    return { status, headers: { get: () => null }, body: said };
  };

  return { client: new JiraClient(transport), asked };
}

it("lists the site's teams through every page, without the archived ones, and asks for the site's ids once", async () => {
  const { client, asked } = atlassian((_method, url) => {
    expect(url.searchParams.get('siteId')).toBe('cloud-1');
    return url.searchParams.get('cursor')
      ? { body: { entities: [{ teamId: 't1', displayName: 'Compras', state: 'ACTIVE' }], cursor: null } }
      : {
          body: {
            entities: [
              { teamId: 't2', displayName: 'Pagos', state: 'ACTIVE' },
              { teamId: 't3', displayName: 'Viejo', state: 'ARCHIVED' },
            ],
            cursor: 'c1',
          },
        };
  });

  const teams = await jiraTeams(client, 'https://lista.atlassian.net');

  expect(teams).toEqual([
    { id: 't1', name: 'Compras' },
    { id: 't2', name: 'Pagos' },
  ]);
  expect(asked).toEqual(['POST /gateway/api/graphql', ...Array(2).fill('GET /gateway/api/public/teams/v1/org/org-1/teams')]);
});

it("reads a team's people, and nobody else", async () => {
  const { client, asked } = atlassian((_method, url, body) => {
    if (url.pathname.endsWith('/t1/members'))
      return body.after
        ? { body: { results: [{ accountId: 'a1' }], pageInfo: { hasNextPage: false, endCursor: null } } }
        : { body: { results: [{ accountId: 'a2' }], pageInfo: { hasNextPage: true, endCursor: 'c1' } } };

    return { body: { values: url.searchParams.getAll('accountId').map((accountId) => ({ accountId, displayName: accountId === 'a1' ? 'Ana' : 'Luis' })) } };
  });

  const people = await teamPeople(client, 'https://personas.atlassian.net', 't1');

  expect(people).toEqual([
    { id: 'a1', name: 'Ana' },
    { id: 'a2', name: 'Luis' },
  ]);
  expect(asked.some((path) => path.includes('assignable'))).toBe(false);
});

it("says a token can't read the teams, and that there's no such team", async () => {
  const refused = atlassian(() => ({ status: 403, body: { message: 'Forbidden' } })).client;
  const none = atlassian(() => ({ status: 404, body: {} })).client;

  await expect(jiraTeams(refused, 'https://sin-acceso.atlassian.net')).rejects.toMatchObject({ code: 'forbidden' });
  expect(await jiraTeam(none, 'https://sin-acceso.atlassian.net', 't9')).toBeNull();
});
