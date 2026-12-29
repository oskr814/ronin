import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { ExternalProject } from '@platform/integrations/contract/projects.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { Access } from '@domains/access/types.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
// The tracker answers with the epic as it is now.
const tracker = vi.hoisted(() => ({
  epic: null as ExternalProject | null,
  reads: 0,
  gone: false,
  wait: Promise.resolve() as Promise<void>,
  told: [] as object[],
}));
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (_db: unknown, event: object) => void tracker.told.push(event) }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({
    resolve: async () => ({
      projects: {
        get: async () => {
          tracker.reads += 1;
          await tracker.wait;
          if (tracker.gone) throw new IntegrationError('not_found', 'no está');
          return tracker.epic;
        },
      },
    }),
  }),
}));

const { projectsRoutes } = await import('../routes.js');
const { saveProject, staleProjects } = await import('@domains/model/projects/store.js');

const REPO = 'northwind/shoppingcart';
const SEES: Access = { admin: false, repos: [{ repo: REPO, role: 'todo' }] };
const call = (path: string, access = SEES) => projectsRoutes().request(path, undefined, { session: { login: 'ana', token: 't' }, access } as never);

// /api/projects/:n (#954), against a real Postgres: a project's page, with
// its issues as the dashboard opens them, read again when it's stale.
describe.skipIf(!TEST_DATABASE_URL)('the project routes', () => {
  let drop: () => Promise<void>;
  let conn: string;
  let workspace: string;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['follows', 'tracker_projects', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db!.deleteFrom(table).execute();
    conn = (
      await db!
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    tracker.reads = 0;
    tracker.gone = false;
    tracker.told = [];
    tracker.wait = Promise.resolve();
    tracker.epic = {
      ref: { connectionId: conn, kind: 'project', id: '100' },
      kind: 'epic',
      key: 'SAN-20',
      title: 'Checkout en un paso',
      body: 'Todo en una pantalla',
      stateName: 'En curso',
      open: true,
      closedReason: null,
      url: 'https://tracker.example.com/SAN-20',
      children: [
        {
          ref: { connectionId: conn, kind: 'work', id: '101' },
          key: 'SAN-21',
          title: 'Guardar la dirección',
          url: 'https://tracker.example.com/SAN-21',
          stateName: 'Finalizada',
          open: false,
          done: true,
          changes: [],
        },
      ],
    };
  });

  it('shows the page with its issues by their id in the dashboard, and its description', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);

    // Act
    const res = await call(`/${saved.id}`);

    // Assert
    expect(res.status).toBe(200);
    const { project } = await res.json();
    expect(project).toMatchObject({ id: `project:${saved.id}`, tracker: 'jira', kind: 'epic', key: 'SAN-20', body: 'Todo en una pantalla', followed: false });
    expect(project.issues).toEqual([expect.objectContaining({ item: 'tienda/SAN-21', key: 'SAN-21', done: true, inRonin: false })]);
    expect(project.specs).toEqual([]);
    expect(tracker.reads).toBe(0);
  });

  it("counts a spec's parts as its issues in the spec's order, not the spec's own issue, and gives each part its PR (#1141)", async () => {
    // Arrange: the project Linear made for the spec, with the spec's issue moved in and its two parts.
    const child = (id: string, key: string, done: boolean, changes: ExternalProject['children'][number]['changes'] = []) => ({
      ref: { connectionId: conn, kind: 'work' as const, id },
      key,
      title: `Título de ${key}`,
      url: `https://tracker.example.com/${key}`,
      stateName: done ? 'Done' : 'In Review',
      open: !done,
      done,
      changes,
    });
    const pr = (n: number, state: 'open' | 'merged') => ({ url: `https://github.com/${REPO}/pull/${n}`, number: n, state, author: 'ronin-agent' });
    tracker.epic = {
      ...tracker.epic!,
      kind: 'project',
      key: null,
      children: [child('p2', 'PROJ-13', false), child('p1', 'PROJ-12', true), child('s', 'PROJ-11', false, [pr(42, 'open'), pr(41, 'merged')])],
    };
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic);
    const project = (await db!.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    const work = (
      await db!
        .insertInto('works')
        .values({
          workspace_id: workspace,
          project_id: project,
          title: 'Checkout en un paso',
          origin: 'spec',
          state: 'in_review',
          key: 'PROJ-11',
          options: '{}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const changes = await db!
      .insertInto('changes')
      .values([
        { project_id: project, work_id: work, branch: 'feat/proj-11-api', state: 'merged' },
        { project_id: project, work_id: work, branch: 'feat/proj-11-web', state: 'open' },
      ])
      .returning('id')
      .execute();
    const tasks = await db!
      .insertInto('tasks')
      .values([
        { work_id: work, position: 1, title: 'API', state: 'merged', change_id: changes[0].id },
        { work_id: work, position: 2, title: 'Web', state: 'in_review', change_id: changes[1].id },
      ])
      .returning('id')
      .execute();
    await db!
      .insertInto('external_refs')
      .values([
        { entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: 's' },
        { entity_type: 'task', entity_id: tasks[0].id, connection_id: conn, kind: 'work', external_id: 'p1' },
        { entity_type: 'task', entity_id: tasks[1].id, connection_id: conn, kind: 'work', external_id: 'p2' },
        { entity_type: 'change', entity_id: changes[0].id, connection_id: conn, kind: 'change', external_id: `${REPO}#41`, url: pr(41, 'merged').url },
        { entity_type: 'change', entity_id: changes[1].id, connection_id: conn, kind: 'change', external_id: `${REPO}#42`, url: pr(42, 'open').url },
      ])
      .execute();

    // Act
    const { project: view } = await (await call(`/${saved.id}`)).json();

    // Assert
    expect(view.issues.map((i: { key: string }) => i.key)).toEqual(['PROJ-12', 'PROJ-13']);
    expect(view.issues).toEqual([
      expect.objectContaining({ key: 'PROJ-12', inRonin: true, changes: [{ url: pr(41, 'merged').url, number: 41, state: 'merged', author: null }] }),
      expect.objectContaining({ key: 'PROJ-13', inRonin: true, changes: [{ url: pr(42, 'open').url, number: 42, state: 'open', author: null }] }),
    ]);
    expect(view.specs).toEqual([{ item: 'tienda/PROJ-11', key: 'PROJ-11', title: 'Título de PROJ-11' }]);
  });

  it('lists the issues as they were made, whatever order the tracker gives them in', async () => {
    // Arrange: the tracker gives the newest first.
    const [first] = tracker.epic!.children;
    const child = (id: string, key: string) => ({ ...first, ref: { ...first.ref, id }, key });
    tracker.epic = { ...tracker.epic!, children: [child('110', 'SAN-110'), child('22', 'SAN-22'), child('9', 'SAN-9')] };
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic);

    // Act
    const { project } = await (await call(`/${saved.id}`)).json();

    // Assert
    expect(project.issues.map((i: { key: string }) => i.key)).toEqual(['SAN-9', 'SAN-22', 'SAN-110']);
  });

  it('reads it again behind the page once something changed in its tracker (#1293), and not before', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    await call(`/${saved.id}`);
    const before = tracker.reads;
    await staleProjects(db!, { connectionId: conn });

    // Act
    await call(`/${saved.id}`);
    await vi.waitFor(() => expect(tracker.told).toHaveLength(1));
    await call(`/${saved.id}`);

    // Assert
    expect([before, tracker.reads]).toEqual([0, 1]);
    expect(tracker.told).toEqual([{ type: 'tracker', repo: REPO, items: [] }]);
  });

  it('shows the last read at once with a tracker that takes 5 s, reading it only once, and then what it brought', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    await db!
      .updateTable('tracker_projects')
      .set({ read_at: new Date(Date.now() - 11 * 60_000).toISOString() })
      .execute();
    tracker.epic = { ...tracker.epic!, title: 'Checkout en una pantalla' };
    let answer = () => {};
    tracker.wait = new Promise((resolve) => (answer = resolve));

    // Act
    const [first, second] = await Promise.all([call(`/${saved.id}`), call(`/${saved.id}`)]);
    const meanwhile = [(await first.json()).project.title, (await second.json()).project.title];
    answer();
    await vi.waitFor(() => expect(tracker.told).toHaveLength(1));
    const { project } = await (await call(`/${saved.id}`)).json();

    // Assert
    expect(meanwhile).toEqual([saved.title, saved.title]);
    expect(tracker.reads).toBe(1);
    expect(project.title).toBe('Checkout en una pantalla');
  });

  it('keeps showing it when its tracker fails, and tries again on the next request', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    await staleProjects(db!, { connectionId: conn });
    tracker.wait = Promise.reject(new Error('Jira no respondió'));
    tracker.wait.catch(() => {});

    // Act
    const failed = await call(`/${saved.id}`);
    await vi.waitFor(() => expect(tracker.reads).toBe(1));
    tracker.wait = Promise.resolve();
    await vi.waitFor(async () => {
      await call(`/${saved.id}`);
      expect(tracker.told).toHaveLength(1);
    });

    // Assert
    expect(failed.status).toBe(200);
    expect(tracker.reads).toBe(2);
  });

  it("refuses one of a repo the person doesn't see", async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);

    // Act
    const res = await call(`/${saved.id}`, { admin: false, repos: [] });

    // Assert
    expect(res.status).toBe(404);
  });

  const refresh = (id: string, access = SEES) =>
    projectsRoutes().request(`/${id}/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login: 'ana', token: 't' },
      access,
    } as never);

  it('Actualizar answers once it was read, with how it was closed, and tells the open pages (#1617)', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    tracker.epic = { ...tracker.epic!, open: false, closedReason: 'not_planned', stateName: 'Descartado' };

    // Act
    const res = await refresh(saved.id);

    // Assert
    expect(res.status).toBe(200);
    expect(tracker.reads).toBe(1);
    expect(tracker.told).toEqual([{ type: 'tracker', repo: REPO, items: [] }]);
    const { project } = await (await call(`/${saved.id}`)).json();
    expect(project).toMatchObject({ state: 'Descartado', open: false, closedReason: 'not_planned' });
  });

  it('Actualizar says it when the tracker does not answer, and keeps what was read (#1617)', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    tracker.wait = Promise.reject(new Error('sin red'));
    tracker.wait.catch(() => {});

    // Act
    const res = await refresh(saved.id);

    // Assert
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo leer de JIRA. Se muestra lo último leído.' });
    expect((await (await call(`/${saved.id}`)).json()).project.title).toBe('Checkout en un paso');
  });

  it('Actualizar says when it is gone from its tracker, and is not for who does not see its repo (#1617)', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    tracker.gone = true;

    // Act
    const hidden = await refresh(saved.id, { admin: false, repos: [] });
    const readsThen = tracker.reads;
    const res = await refresh(saved.id);

    // Assert
    expect([hidden.status, readsThen]).toEqual([404, 0]);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Ya no está en JIRA.' });
  });
});
