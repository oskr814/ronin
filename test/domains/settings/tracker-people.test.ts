import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { sealedJira } from '@platform/integrations/jira/credential.js';
import { JiraSimulator } from '@platform/integrations/jira/simulator.js';
import { setConnectionCredential } from '@platform/integrations/registry/credentials.js';

// Who someone is in JIRA, from Perfil to JIRA's own API: what each page asks it.
useTestDb(['events', 'settings_log', 'team_members', 'users', 'projects', 'workspaces', 'connections']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (original) => ({
  ...(await original<object>()),
  loadRepos: async () => [{ productRepo: 'northwind/tienda', productRepoPath: '/x' }],
}));

const { dashboardApp } = await import('@apps/api/routes.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };
const saved = mutable.connectionsKey;
const ADMIN: Access = { admin: true, repos: [{ repo: 'northwind/tienda', role: 'admin' }] };
const PEOPLE = '/api/settings/profile/people?tracker=jira&key=northwind';

const call = (path: string, init: RequestInit = {}) =>
  dashboardApp.request(path, init, { session: { login: 'ana-dev', token: 't' }, access: ADMIN, incoming: {} as never, outgoing: {} as never });
const post = (path: string, body: unknown) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;

let sim: JiraSimulator;
let site: string;
let connection: string;
let down = false;
let n = 0;

beforeEach(async () => {
  mutable.connectionsKey = KEY;
  down = false;
  sim = new JiraSimulator();
  sim.addProject('APP');
  // Another one each time: what's known of a site is kept.
  site = `https://northwind-${++n}.atlassian.net`;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (!url.hostname.endsWith('.atlassian.net')) throw new Error(`no se esperaba ${url.hostname}`);
    if (down) throw new Error('sin red');
    const reply = await sim.transport(init.method ?? 'GET', url.pathname + url.search, init.body ? JSON.parse(String(init.body)) : undefined);

    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });

  const db = getDb();
  ({ id: connection } = await db
    .insertInto('connections')
    .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: JSON.stringify({ site }) })
    .returning('id')
    .executeTakeFirstOrThrow());
  await setConnectionCredential(db, connection, sealedJira({ site, email: 'persona@gmail.com', token: 'tok' }), KEY, 'ana-dev');
  const { id } = await db
    .insertInto('workspaces')
    .values({
      slug: 'northwind',
      name: 'Northwind',
      issues_connection_id: connection,
      issues_scope: JSON.stringify({ jira: { connectionId: connection, projectKey: 'APP', projectName: 'Aplicación' } }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db.insertInto('projects').values({ workspace_id: id, repo: 'northwind/tienda', config: '{}' }).execute();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  mutable.connectionsKey = saved;
});

const usersAsked = () => sim.requests.filter((r) => r.includes('/user/'));
const chooseTeam = async (members: string[]) => {
  sim.teams = new Map([['t1', { name: 'Pagos', members }]]);
  const res = await post('/api/settings/integrations/jira/team?workspace=northwind', { connection, team: 't1' });
  sim.requests.length = 0;
  return res;
};

describe('who someone is in JIRA, from Perfil', () => {
  it('opens Ajustes without asking JIRA anything, also when it is down', async () => {
    down = true;

    const page = await json(call('/api/settings'));

    expect(sim.requests).toEqual([]);
    expect(page.jira).toEqual([expect.objectContaining({ key: 'northwind', team: 'APP', listed: false })]);
  });

  it('finds people by name in a project of a thousand, in one read, and saves the one chosen by asking only for them', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => sim.addUser(`Ana ${i}`));

    const nothing = await json(call(PEOPLE));
    const found = await json(call(`${PEOPLE}&q=ana`));
    const searched = usersAsked();
    sim.requests.length = 0;
    const done = await post('/api/settings/profile', { jira: { key: 'northwind', id: people[700]!.id } });

    expect(nothing.people).toEqual([]);
    expect(found.people).toHaveLength(20);
    expect(searched).toHaveLength(1);
    expect((await json(done)).perfil.jira).toEqual({ northwind: { id: people[700]!.id, name: 'Ana 700' } });
    expect(usersAsked()).toEqual([expect.stringContaining(`&${new URLSearchParams({ accountId: people[700]!.id })}`)]);
  });

  it("offers the chosen team's people and nobody else, in one read for who asks at once", async () => {
    const [ana, luis] = [sim.addUser('Ana'), sim.addUser('Luis')];
    sim.addUser('Otra persona');
    await chooseTeam([luis.id, ana.id]);

    const both = await Promise.all([json(call(PEOPLE)), json(call(PEOPLE))]);
    const again = await json(call(PEOPLE));

    const team = [
      { id: ana.id, name: 'Ana' },
      { id: luis.id, name: 'Luis' },
    ];
    expect([...both, again].map((r) => r.people)).toEqual([team, team, team]);
    expect(sim.requests.filter((r) => r.includes('/members'))).toHaveLength(1);
    expect(sim.requests.some((r) => r.includes('assignable'))).toBe(false);
  });

  it('says JIRA failed, keeps nothing of it, and answers as soon as JIRA does', async () => {
    const ana = sim.addUser('Ana');
    await chooseTeam([ana.id]);
    down = true;

    const failed = await call(PEOPLE);
    down = false;
    const retried = await json(call(PEOPLE));

    expect(failed.status).toBe(502);
    expect((await json(failed)).error).toContain('JIRA no respondió');
    expect(retried.people).toEqual([{ id: ana.id, name: 'Ana' }]);
  });

  it('keeps who they were when the team changes, or when JIRA refuses another', async () => {
    const [ana, luis] = [sim.addUser('Ana'), sim.addUser('Luis')];
    await post('/api/settings/profile', { jira: { key: 'northwind', id: ana.id } });

    await chooseTeam([luis.id]);
    const refused = await post('/api/settings/profile', { jira: { key: 'northwind', id: 'acc-nadie' } });
    await post('/api/settings/profile', { name: 'Ana Rivera' });

    expect(refused.status).toBe(400);
    expect((await json(call('/api/settings'))).perfil).toMatchObject({ name: 'Ana Rivera', jira: { northwind: { id: ana.id, name: 'Ana' } } });
  });

  it('chooses a team of the site, keeps it when the project changes, and takes it out', async () => {
    sim.addProject('OPS');
    sim.teams = new Map([['t1', { name: 'Pagos', members: [] }]]);
    const scope = async () => (await getDb().selectFrom('workspaces').select('issues_scope').executeTakeFirstOrThrow()).issues_scope?.jira;

    const listed = await json(call('/api/settings/integrations/jira/teams?workspace=northwind'));
    const unknown = await post('/api/settings/integrations/jira/team?workspace=northwind', { connection, team: 't9' });
    await chooseTeam([]);
    await post('/api/settings/integrations/jira/project?workspace=northwind', { connection, project: 'OPS' });
    const kept = await scope();
    await post('/api/settings/integrations/jira/team?workspace=northwind', { connection, team: null });

    expect(listed.teams).toEqual([{ id: 't1', name: 'Pagos' }]);
    expect(unknown.status).toBe(422);
    expect(kept).toMatchObject({ projectKey: 'OPS', team: { id: 't1', name: 'Pagos' } });
    expect(await scope()).toEqual({ connectionId: connection, projectKey: 'OPS', projectName: 'Proyecto OPS' });
  });

  it("says when the token can't read the teams, and people are still found by name", async () => {
    sim.teams = null;
    const ana = sim.addUser('Ana');

    const teams = await call('/api/settings/integrations/jira/teams?workspace=northwind');
    const found = await json(call(`${PEOPLE}&q=an`));

    expect(teams.status).toBe(403);
    expect(found.people).toEqual([{ id: ana.id, name: 'Ana' }]);
  });
});
