import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ToolGet, ToolRequest } from '@platform/tools/request.js';

const at = vi.hoisted(() => ({ db: null as unknown, log: [] as Array<{ what: string; from: string; to: string }> }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));

const { checkTool, connectTool, editTool, pauseTool, removeTool, setToolAccess, setToolRepos, toolsView } = await import('../tools.js');
const { useTool } = await import('@platform/tools/use.js');

const SHOP = 'northwind/shoppingcart';
const OFFICE = 'northwind/backoffice';
const API = 'northwind/api';
const TOKEN = 'sntrys_prueba';
const mutable = config as unknown as { connectionsKey: string };

// A Sentry with an organization and two projects; only its token opens it.
function sentry(over: Record<string, { status?: number; body?: unknown }> = {}) {
  const calls: ToolRequest[] = [];
  const answers: Record<string, unknown> = {
    '/api/0/organizations/': [{ slug: 'northwind' }],
    '/api/0/organizations/northwind/projects/': [{ slug: 'web' }, { slug: 'pagos' }],
    '/api/0/projects/northwind/web/issues/': [{ id: '42', title: 'TypeError', metadata: { value: `token ${TOKEN}`, password: 'hunter2' } }],
    '/api/0/organizations/northwind/issues/42/': { id: '42', project: { slug: 'web' } },
    '/api/0/organizations/northwind/issues/43/': { id: '43', project: { slug: 'pagos' } },
  };
  const get: ToolGet = async (asked) => {
    calls.push(asked);
    const path = new URL(asked.url).pathname;
    const { status, body } = over[path] ?? {};
    if (asked.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, headers: {}, text: '{}' };
    const found = body ?? answers[path];

    return { status: status ?? (found === undefined ? 404 : 200), headers: {}, text: JSON.stringify(found ?? {}) };
  };

  return { get, calls };
}

// A workspace's optional tools (#1670), against a real Postgres. Invented data.
describe.skipIf(!TEST_DATABASE_URL)("a workspace's tools", () => {
  let db: Db;
  let drop: () => Promise<void>;
  const saved = mutable.connectionsKey;
  const body = { kind: 'sentry', url: 'https://sentry.example.com/', credential: TOKEN };
  const run = { repos: [SHOP], at: SHOP, login: null, item: '#27' };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['workspace_tools', 'projects', 'workspaces'] as const) await db.deleteFrom(table).execute();
    at.log.length = 0;
    mutable.connectionsKey = 'clave-de-las-conexiones';
    for (const [slug, repo] of [
      ['tienda', SHOP],
      ['oficina', OFFICE],
    ] as const) {
      const { id } = await db.insertInto('workspaces').values({ slug, name: slug, issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow();
      await db.insertInto('projects').values({ workspace_id: id, repo, config: '{}' }).execute();
    }
  });
  afterEach(() => {
    mutable.connectionsKey = saved;
  });

  // Connected, and given to the repository with its project.
  async function connected() {
    const { id } = await connectTool('ana', 'tienda', body, sentry().get);
    await setToolRepos('ana', 'tienda', id, { repos: [{ repo: SHOP, resource: 'northwind/web' }] });

    return id;
  }

  it('asks it first, keeps its credential sealed and says what there is to choose', async () => {
    const { id, options } = await connectTool('ana', 'tienda', body, sentry().get);

    const row = await db.selectFrom('workspace_tools').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const view = await toolsView('tienda');
    expect(options).toEqual(['northwind/pagos', 'northwind/web']);
    expect(row.credential_sealed).not.toContain(TOKEN);
    expect(view.tools).toMatchObject([{ id, slug: 'sentry', name: 'Sentry', url: 'https://sentry.example.com', state: 'ok', repos: [], uses: [] }]);
    expect(JSON.stringify([view, at.log])).not.toContain(TOKEN);
  });

  it("keeps nothing when it turns the credential down or doesn't answer as it should", async () => {
    const page: ToolGet = async () => ({ status: 200, headers: {}, text: '<html>' });

    await expect(connectTool('ana', 'tienda', { ...body, credential: 'otra' }, sentry().get)).rejects.toThrow('No acepta la credencial');
    await expect(connectTool('ana', 'tienda', body, page)).rejects.toThrow('una página');
    expect((await toolsView('tienda')).tools).toEqual([]);
  });

  it.each([
    [{ url: 'ftp://sentry.example.com' }, 'https://'],
    [{ url: 'https://ana:clave@sentry.example.com' }, 'sin usuario'],
    [{ credential: 'a\nb' }, 'una sola línea'],
    [{ kind: 'otra' }, 'No se puede conectar'],
    [{ kind: 'api', name: 'Logs', purpose: 'Los logs', paths: ['/v1?x=1'] }, 'no es una ruta'],
    [{ kind: 'api', name: 'Logs', purpose: 'Los logs', paths: ['/v1'], auth: 'header', header: 'Host' }, 'encabezado no sirve'],
  ])('refuses %j', async (over, why) => {
    await expect(connectTool('ana', 'tienda', { ...body, ...over }, sentry().get)).rejects.toThrow(why);
  });

  it("gives a run what it asks of its repository's project, without credentials, and notes it", async () => {
    await connected();
    const { get, calls } = sentry();

    const { raw } = (await useTool({ tool: 'sentry', path: '/issues?limit=5' }, run, get)) as { raw: string };

    expect(JSON.parse(raw)).toEqual({ items: [{ id: '42', title: 'TypeError', metadata: { value: 'token [oculto]', password: '[oculto]' } }] });
    expect(calls.map((c) => c.url)).toEqual(['https://sentry.example.com/api/0/projects/northwind/web/issues/?limit=5']);
    expect((await toolsView('tienda')).tools[0]!.uses).toMatchObject([{ repo: SHOP, login: null, item: '#27', path: '/issues?limit=5', error: null }]);
  });

  it("doesn't give an error of another project, nor say there is one", async () => {
    await connected();
    const { get, calls } = sentry();

    await expect(useTool({ tool: 'sentry', path: '/issues/43/events/latest' }, run, get)).rejects.toThrow('no existe');
    expect(calls).toHaveLength(1);
  });

  it('lists what there is, and not to another workspace', async () => {
    await connected();

    expect(await useTool({}, run)).toMatchObject({ tools: [{ name: 'sentry', repos: [{ repo: SHOP, resource: 'northwind/web' }] }] });
    expect(await useTool({}, { ...run, repos: [OFFICE], at: OFFICE })).toEqual({ tools: [] });
    await expect(useTool({ tool: 'sentry', path: '/issues', repo: OFFICE }, run)).rejects.toThrow('no está entre');
  });

  // Another repository of the same workspace, which has nothing of it.
  async function another() {
    const { id } = await db.selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirstOrThrow();
    await db.insertInto('projects').values({ workspace_id: id, repo: API, config: '{}' }).execute();

    return { repos: [API], at: API, login: 'beto', item: null };
  }

  it('is asked from any repository of the workspace, of any project', async () => {
    await connected();
    const beto = await another();
    const { get, calls } = sentry({ '/api/0/projects/northwind/pagos/issues/': { body: [] } });

    const there = await useTool({ tool: 'sentry' }, beto, get);
    await useTool({ tool: 'sentry', path: '/issues', resource: 'northwind/pagos' }, beto, get);

    expect(there).toEqual({ resources: ['northwind/pagos', 'northwind/web'] });
    expect(calls.at(-1)!.url).toBe('https://sentry.example.com/api/0/projects/northwind/pagos/issues/');
    await expect(useTool({ tool: 'sentry', path: '/issues' }, beto, get)).rejects.toThrow('--resource');
    await expect(useTool({ tool: 'sentry', path: '/issues', resource: '../x' }, beto, get)).rejects.toThrow('no sirve');
  });

  it('by its repositories, gives each one only what theirs have', async () => {
    const id = await connected();
    const beto = await another();
    const { get, calls } = sentry();
    await setToolAccess('ana', 'tienda', id, { access: 'repos' });

    const [listed, resources] = [await useTool({}, beto, get), await useTool({ tool: 'sentry' }, run, get)];

    expect([listed, resources]).toEqual([{ tools: [] }, { resources: ['northwind/web'] }]);
    await expect(useTool({ tool: 'sentry', path: '/issues', resource: 'northwind/web' }, beto, get)).rejects.toThrow('No hay ninguna');
    await expect(useTool({ tool: 'sentry', path: '/issues', resource: 'northwind/pagos' }, run, get)).rejects.toThrow('no es de un repositorio');
    expect(calls).toEqual([]);
    expect(at.log.at(-1)).toMatchObject({ from: 'Sentry: la consulta todo el workspace', to: 'Sentry: se consulta según los repositorios' });
  });

  it('is refused once its repository leaves the workspace', async () => {
    await connected();
    await db.updateTable('projects').set({ archived_at: new Date().toISOString() }).where('repo', '=', SHOP).execute();

    await expect(useTool({ tool: 'sentry', path: '/issues' }, run, sentry().get)).rejects.toThrow('No hay ninguna');
  });

  it('says in its page that the credential stopped working, until it answers again', async () => {
    const id = await connected();
    const refused: ToolGet = async () => ({ status: 401, headers: {}, text: '' });

    await expect(useTool({ tool: 'sentry', path: '/issues' }, run, refused)).rejects.toThrow('un administrador tiene que cambiarla');
    const broken = (await toolsView('tienda')).tools[0]!.state;
    await checkTool('tienda', id, sentry().get);

    expect([broken, (await toolsView('tienda')).tools[0]!.state]).toEqual(['refused', 'ok']);
  });

  it("isn't asked while it's paused", async () => {
    const id = await connected();
    const { get, calls } = sentry();
    await pauseTool('ana', 'tienda', id, { paused: true });

    await expect(useTool({ tool: 'sentry', path: '/issues' }, run, get)).rejects.toThrow('en pausa');
    expect([calls, (await toolsView('tienda')).tools[0]!.state]).toEqual([[], 'paused']);
  });

  it("doesn't send the credential it has to another server", async () => {
    const id = await connected();
    const { get, calls } = sentry();

    await expect(editTool('ana', 'tienda', id, { url: 'https://otra.example.com' }, get)).rejects.toThrow('otra vez');
    await editTool('ana', 'tienda', id, { name: 'Errores' }, get);

    expect(calls.every((c) => c.url.startsWith('https://sentry.example.com/'))).toBe(true);
    expect((await toolsView('tienda')).tools[0]).toMatchObject({ name: 'Errores', slug: 'sentry', repos: [{ repo: SHOP }] });
  });

  it('takes only repositories of its workspace, each with what it gets', async () => {
    const { id } = await connectTool('ana', 'tienda', body, sentry().get);

    await expect(setToolRepos('ana', 'tienda', id, { repos: [{ repo: OFFICE, resource: 'northwind/web' }] })).rejects.toThrow('no es de este workspace');
    await expect(setToolRepos('ana', 'tienda', id, { repos: [{ repo: SHOP, resource: 'web' }] })).rejects.toThrow('Falta decir');
    await expect(setToolRepos('ana', 'oficina', id, { repos: [] })).rejects.toThrow('ya no está');
  });

  it('goes with its credential and its uses', async () => {
    const id = await connected();

    await removeTool('ana', 'tienda', id);

    expect((await toolsView('tienda')).tools).toEqual([]);
    expect(at.log.at(-1)).toMatchObject({ from: 'Sentry', to: 'quitada' });
  });

  it("asks Grafana only a panel's saved query, after checking its folder", async () => {
    const calls: ToolRequest[] = [];
    const dashboard = {
      uid: 'ventas',
      panels: [{ id: 1, title: 'Pedidos', datasource: { uid: 'base', type: 'postgres' }, targets: [{ refId: 'A', rawSql: 'select 1' }] }],
    };
    const get: ToolGet = async (asked) => {
      calls.push(asked);
      const { pathname, search } = new URL(asked.url);
      const found = pathname.endsWith('/uid/ventas')
        ? { meta: { folderUid: 'fe1x2' }, dashboard }
        : search.includes('dash-folder')
          ? [{ uid: 'fe1x2', title: 'Tienda' }]
          : [];

      return asked.body
        ? { status: 400, headers: {}, text: '{"results":{"A":{"error":"la base no responde"}}}' }
        : { status: 200, headers: {}, text: JSON.stringify(found) };
    };
    const { id, options } = await connectTool('ana', 'tienda', { kind: 'grafana', url: 'https://grafana.example.com', credential: TOKEN }, get);
    await setToolRepos('ana', 'tienda', id, { repos: [{ repo: SHOP, resource: options[0]! }] });

    await expect(useTool({ tool: 'grafana', path: '/dashboards/ventas/panels/1' }, run, get)).rejects.toThrow('error 400: la base no responde');

    expect(calls.at(-1)).toMatchObject({ url: 'https://grafana.example.com/api/ds/query', body: { queries: [{ rawSql: 'select 1' }] } });
    expect(calls.filter((call) => call.body)).toHaveLength(1);
  });
});
