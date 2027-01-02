import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { ToolRequest } from '@platform/tools/request.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation, startConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';

// A tool of the workspace connected from the chat (#1670), on a real
// database: an administrator writes its credential on the card, and it's in
// clear nowhere else: no table, no log, no answer.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
const TOKEN = 'valor-reconocible-7f3a9';
let db: Db | null = null;
const out: string[] = [];
const asks = vi.hoisted(() => [] as ToolRequest[]);
// The credential «espera» is answered when the test says.
const held = vi.hoisted(() => ({ go: () => {} }));
const release = () => held.go();

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();

  return { ...real, config: { ...real.config, connectionsKey: 'clave-de-prueba' } };
});
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));
vi.mock('@domains/workspaces/settings.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  record: async (entry: unknown) => void out.push(JSON.stringify(entry)),
}));
// A Sentry with two projects, which only its token opens.
vi.mock('@platform/tools/request.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toolGet: async (asked: ToolRequest) => {
    asks.push(asked);
    if (asked.headers.authorization === 'Bearer espera') await new Promise<void>((go) => (held.go = go));
    if (asked.headers.authorization !== 'Bearer valor-reconocible-7f3a9') return { status: 401, headers: {}, text: '{}' };
    const projects = asked.url.includes('/projects/');

    return { status: 200, headers: {}, text: JSON.stringify(projects ? [{ slug: 'web' }, { slug: 'pagos' }] : [{ slug: 'northwind' }]) };
  },
}));
const accessOf = vi.hoisted(() => (login: string): Access => ({
  admin: login === 'ana-dev',
  repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: login !== 'mira', desplegar: false } }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));

const { takeChatAction } = await import('../actions/take.js');
const { chatRoutes } = await import('../routes.js');
const { workspaceItem, workspaceOffered } = await import('../workspace.js');

const env = (login: string) => ({ session: { login, token: 't' }, access: accessOf(login) }) as never;

async function press(id: string, login: string, body: unknown = {}, what = 'confirm') {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const response = await chatRoutes().request(`/actions/${id}/${what}`, init, env(login));
  const text = await response.text();
  out.push(text);

  return { status: response.status, body: JSON.parse(text) as Record<string, any> };
}

async function wholeDatabase(): Promise<string> {
  const tables = await sql<{ name: string }>`select table_name as name from information_schema.tables where table_schema = current_schema()`.execute(db!);
  const dumps = await Promise.all(tables.rows.map(({ name }) => sql<{ row: string }>`select t::text as row from ${sql.table(name)} t`.execute(db!)));

  return dumps.flatMap((dump) => dump.rows.map((r) => r.row)).join('\n');
}

describe.skipIf(!TEST_DATABASE_URL)('a tool connected from the chat', () => {
  let drop: () => Promise<void>;
  let workspace = '';

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    for (const way of ['log', 'error'] as const) vi.spyOn(console, way).mockImplementation((...args: unknown[]) => void out.push(args.map(String).join(' ')));
    const made = await db!.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow();
    workspace = made.id;
    await db!.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await drop();
  });

  beforeEach(async () => {
    out.length = 0;
    asks.length = 0;
    await db!.deleteFrom('workspace_tools').execute();
  });

  async function asked(input: Record<string, unknown>, by = 'ana-dev', from: 'item' | 'workspace' = 'item') {
    const opened =
      from === 'item'
        ? await openConversation(db!, REPO, { item: ITEM, kind: 'change', related: [] })
        : await startConversation(db!, { workspaceId: workspace, owner: by, repo: REPO, text: 'Conecta Sentry' });
    const { n } = await addMessage(db!, opened, { kind: 'person', author: by, text: 'Agrega Sentry', status: 'taken' });
    const row = await askChatAction(db!, {
      conversationId: opened.id,
      messageN: n,
      repo: REPO,
      item: from === 'item' ? ITEM : workspaceItem(workspace),
      name: 'tool.connect',
      action: 'tool-connect',
      input,
      askedBy: by,
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const tools = () => db!.selectFrom('workspace_tools').selectAll().execute();

  it.each(['item', 'workspace'] as const)('leaves a card, and with its credential connects it, in clear nowhere (%s)', async (from) => {
    // Arrange
    const row = await asked({ kind: 'sentry', resource: 'northwind/web' }, 'ana-dev', from);

    // Act
    const done = await press(row.id, 'ana-dev', { credential: TOKEN });

    // Assert
    expect(row).toMatchObject({ status: 'pending', card: { title: 'Conectar Sentry', button: 'Conectar', asks: { credential: 'Token', user: false } } });
    expect(row.card!.notes[0]).toContain('https://sentry.io');
    expect(done).toMatchObject({
      status: 200,
      body: { status: 'done', outcome: 'Conectada.', tool: { workspace: 'tienda', slug: 'sentry', name: 'Sentry' } },
    });
    expect(await tools()).toMatchObject([{ kind: 'sentry', base_url: 'https://sentry.io', access: 'workspace', created_by: 'ana-dev' }]);
    expect(await db!.selectFrom('workspace_tool_repos').select(['repo', 'resource']).execute()).toEqual([{ repo: REPO, resource: 'northwind/web' }]);
    expect(`${await wholeDatabase()}\n${out.join('\n')}`).not.toContain(TOKEN);
  });

  it('waits for an administrator when someone else asks for it, and only one confirms it', async () => {
    // Arrange
    const row = await asked({ kind: 'sentry' }, 'luis-qa');

    // Act
    const own = await press(row.id, 'luis-qa', { credential: TOKEN });
    const other = await press(row.id, 'otra', { credential: TOKEN });
    const before = asks.length;
    const admin = await press(row.id, 'ana-dev', { credential: TOKEN });

    // Assert
    expect([own.status, other.status, before]).toEqual([403, 403, 0]);
    expect(admin.body).toMatchObject({ status: 'done' });
    expect(await tools()).toMatchObject([{ created_by: 'ana-dev' }]);
  });

  it('keeps the card to try again when the credential is turned down', async () => {
    // Arrange
    const row = await asked({ kind: 'sentry' });

    // Act
    const refused = await press(row.id, 'ana-dev', { credential: 'otra' });
    const empty = await press(row.id, 'ana-dev');
    const again = await press(row.id, 'ana-dev', { credential: TOKEN });

    // Assert
    expect(refused).toMatchObject({ status: 409, body: { status: 'pending', error: 'No acepta la credencial. Hay que revisarla y volver a intentarlo.' } });
    expect(empty).toMatchObject({ status: 409, body: { status: 'pending', error: 'Falta la credencial.' } });
    expect(again.body.status).toBe('done');
  });

  it('connects it once, with two clicks at the same time', async () => {
    // Arrange
    const row = await asked({ kind: 'sentry' });

    // Act
    const both = await Promise.all([press(row.id, 'ana-dev', { credential: TOKEN }), press(row.id, 'ana-dev', { credential: TOKEN })]);

    // Assert
    expect(both.map((b) => b.status).sort()).toEqual([200, 409]);
    expect(await tools()).toHaveLength(1);
  });

  it('gives its place to a card left while it was being tried', async () => {
    // Arrange
    const row = await asked({ kind: 'sentry' });
    const trying = press(row.id, 'ana-dev', { credential: 'espera' });
    await vi.waitFor(() => expect(asks.length).toBe(1));

    // Act
    const next = await asked({ kind: 'jenkins', url: 'https://jenkins.example.com' });
    release();
    const tried = await trying;

    // Assert
    expect(tried).toMatchObject({ status: 409, body: { status: 'replaced' } });
    expect(await getChatAction(db!, next.id)).toMatchObject({ status: 'pending' });
  });

  it('asks for the user that’s missing, and says what an API may read', async () => {
    // Act
    const jenkins = await asked({ kind: 'jenkins', url: 'https://jenkins.example.com' });
    const api = await asked({
      kind: 'api',
      name: 'Pedidos',
      url: 'https://pedidos.example.com',
      purpose: 'El estado de un pedido',
      paths: ['/v1/orders/*'],
      auth: 'header',
      header: 'X-Api-Key',
    });

    // Assert
    expect(jenkins.card!.asks).toEqual({ credential: 'API token', user: true });
    expect(api.card!.asks).toEqual({ credential: 'X-Api-Key', user: false });
    expect(api.card!.notes.join(' ')).toMatch(/pedidos\.example\.com.*\/v1\/orders\/\*.*El estado de un pedido/);
  });

  it.each([
    ['without its URL', { kind: 'jenkins' }, 'ana-dev', 'Falta la URL'],
    ['with its credential in the URL', { kind: 'jenkins', url: 'https://ana:clave@jenkins.example.com' }, 'ana-dev', 'sin usuario ni contraseña'],
    ['for a repository of another workspace', { kind: 'sentry', resource: 'northwind/web', repo: 'contoso/contoso' }, 'ana-dev', 'Falta `repo`'],
    ['from who may not act there', { kind: 'sentry' }, 'mira', 'permiso'],
  ])('refuses one %s', async (_, input, by, why) => {
    // Act
    const row = await asked(input, by);

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: expect.stringContaining(why) });
  });

  it('refuses one that’s connected already', async () => {
    // Arrange
    const first = await asked({ kind: 'sentry' }, 'ana-dev', 'workspace');
    const second = await asked({ kind: 'sentry' });
    await press(first.id, 'ana-dev', { credential: TOKEN });

    // Act
    const late = await press(second.id, 'ana-dev', { credential: TOKEN });
    const third = await asked({ kind: 'sentry' });

    // Assert
    expect(late).toMatchObject({ status: 409, body: { error: expect.stringContaining('ya está conectada') } });
    expect(third).toMatchObject({ status: 'refused' });
    expect(await tools()).toHaveLength(1);
  });

  it('stays connected when the credential doesn’t see the project, and says so', async () => {
    // Arrange
    const row = await asked({ kind: 'sentry', resource: 'northwind/otro' });

    // Act
    const done = await press(row.id, 'ana-dev', { credential: TOKEN });

    // Assert
    expect(done.body).toMatchObject({ status: 'done', outcome: 'Conectada, pero no aparece northwind/otro: se elige en su página.' });
    expect(await db!.selectFrom('workspace_tool_repos').selectAll().execute()).toEqual([]);
  });

  it('is offered in the workspace’s chat only to an administrator: nobody else would see its card', async () => {
    // Act
    const offered = await Promise.all(['ana-dev', 'luis-qa'].map((login) => workspaceOffered(db!, workspace, accessOf(login))));
    const row = await asked({ kind: 'sentry' }, 'luis-qa', 'workspace');

    // Assert
    expect(offered.map((list) => list.some((o) => o.action === 'tool-connect'))).toEqual([true, false]);
    expect(row.status).toBe('refused');
  });
});
