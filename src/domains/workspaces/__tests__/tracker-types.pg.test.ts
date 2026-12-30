import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { setConnectionCredential } from '@platform/integrations/registry/credentials.js';
import { sealedJira } from '@platform/integrations/jira/credential.js';
import { JiraSimulator } from '@platform/integrations/jira/simulator.js';

const SITE = 'https://northwind.atlassian.net';

const at = vi.hoisted(() => ({
  db: null as unknown,
  sim: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
}));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
// JIRA is the simulated one, whatever the credential.
vi.mock('@platform/integrations/jira/client.js', async (original) => ({
  ...(await original<object>()),
  fetchTransport: () => (at.sim as JiraSimulator).transport,
}));

const { setTrackerType, trackerTypes } = await import('../tracker-types.js');
const { workspaceBySlug } = await import('@platform/integrations/registry/credentials.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };

// How each type of a workspace's tracker is listed (#1615), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('the types shown in Ajustes → Workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let connection: string;
  const saved = mutable.connectionsKey;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'works', 'requests', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    at.log.length = 0;
    const sim = new JiraSimulator();
    sim.addProject('APP');
    at.sim = sim;
    mutable.connectionsKey = KEY;

    ({ id: connection } = await db
      .insertInto('connections')
      .values({
        integration: 'jira',
        name: 'JIRA · northwind',
        roles: ['issues'],
        actor_profile: 'personal',
        credential_kind: 'api_key',
        config: JSON.stringify({ site: SITE, issues: { blockedLabel: 'bloqueado' } }),
      })
      .returning('id')
      .executeTakeFirstOrThrow());
    await setConnectionCredential(db, connection, sealedJira({ site: SITE, email: 'persona@gmail.com', token: 'tok' }), KEY, 'ana-dev');
    const jira = { connectionId: connection, projectKey: 'APP', projectName: 'Aplicación' };
    await db
      .insertInto('workspaces')
      .values({ slug: 'default', name: 'ronin', issues_scope: JSON.stringify({ jira }) })
      .execute();
  });

  afterEach(() => {
    mutable.connectionsKey = saved;
  });

  const read = async (tracker: 'github' | 'jira' | 'linear') => trackerTypes(db, tracker, (await workspaceBySlug(db, 'default'))!);
  const issuesOf = async (id: string) => (await db.selectFrom('connections').select('config').where('id', '=', id).executeTakeFirstOrThrow()).config.issues;

  it("lists JIRA's types as they're shown, and keeps only what isn't the default", async () => {
    // Arrange
    const before = await read('jira');

    // Act
    await setTrackerType('ana-dev', 'jira', { connection, type: '2', shown: 'hidden' }, 'default');
    await setTrackerType('ana-dev', 'jira', { connection, type: '1', shown: 'hidden' }, 'default');
    const after = await read('jira');
    const saved = await issuesOf(connection);
    await setTrackerType('ana-dev', 'jira', { connection, type: '2', shown: 'issue' }, 'default');
    await setTrackerType('ana-dev', 'jira', { connection, type: '1', shown: 'project' }, 'default');

    // Assert
    expect(before?.types.map((t) => [t.name, t.shown])).toEqual([
      ['Historia', 'issue'],
      ['Tarea', 'issue'],
      ['Subtarea', 'issue'],
      ['Epic', 'project'],
      ['Iniciativa', 'hidden'],
    ]);
    expect(after?.types.filter((t) => t.shown === 'hidden').map((t) => t.name)).toEqual(['Historia', 'Epic', 'Iniciativa']);
    expect(saved).toEqual({ blockedLabel: 'bloqueado', types: { 1: 'hidden', 2: 'hidden' } });
    expect(await issuesOf(connection)).toEqual({ blockedLabel: 'bloqueado' });
    expect(at.log[0]).toEqual({ what: 'Integraciones · JIRA · qué se muestra', from: 'Historia: Issue', to: 'Historia: No se muestra' });
  });

  it("refuses what a type can't be, a type that isn't there, and another connection's", async () => {
    const set = (body: object) => setTrackerType('ana-dev', 'jira', { connection, ...body }, 'default');

    await expect(set({ type: '1', shown: 'issue' })).rejects.toThrow('Epic no se puede mostrar así');
    await expect(set({ type: '5', shown: 'project' })).rejects.toThrow('Iniciativa no se puede mostrar así');
    await expect(set({ type: '99', shown: 'hidden' })).rejects.toThrow('ese tipo no está entre los de JIRA');
    await expect(set({ connection: '999', type: '2', shown: 'hidden' })).rejects.toThrow('no son los de esa conexión');
    expect(at.log).toEqual([]);
  });

  it("a GitHub issue with sub-issues can be a project, where the workspace's issues are GitHub's", async () => {
    // Arrange
    const without = await read('github');
    const { id: github } = await db
      .insertInto('connections')
      .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.updateTable('workspaces').set({ issues_connection_id: github }).execute();

    // Act
    await setTrackerType('ana-dev', 'github', { connection: github, type: 'parent', shown: 'project' }, 'default');
    const after = await read('github');

    // Assert
    expect(without).toBeNull();
    expect(after?.types.map((t) => [t.id, t.shown])).toEqual([
      ['issue', 'issue'],
      ['parent', 'project'],
      ['milestone', 'project'],
    ]);
    expect(await issuesOf(github)).toEqual({ types: { parent: 'project' } });
  });
});
