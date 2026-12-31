import { Hono } from 'hono';
import type { DashboardEnv } from '@domains/access/types.js';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import type { PlanChange } from '@domains/model/plan-changes.js';

// The parts of a plan changed from the chat (#1241), on a real database:
// spec #14 with three parts, the first one merged, and the third needs the second.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#14`;
let db: Db | null = null;
let acts = true;
// Issue #15, which isn't a spec's: ronin has no plan for it.
const LOOSE = `${REPO}#15`;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => access(),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (_access: Access, id: string) =>
    [ITEM, LOOSE].includes(id) ? { entry: { productRepo: REPO }, ref: { kind: 'issue', number: Number(id.split('#')[1]) }, gh: null } : null,
}));
// GitHub's, which shows the parts as sub-issues.
vi.mock('@domains/model/writes-tracker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/writes-tracker.js')>()),
  showsTasks: async () => true,
}));

const { planChangeCard, planOfItem } = await import('../actions/plan-change.js');
const { chatActionView } = await import('../actions/view.js');
const { takeChatAction } = await import('../actions/take.js');
const { serveReads } = await import('../actions/dashboard-api.js');
const { readsRoutes } = await import('@apps/api/dashboard/reads.js');

// The reads as the API serves them (#1652): `ronin-act ronin GET /api/read/…`.
serveReads(new Hono<DashboardEnv>().route('/api/read', readsRoutes()));
const brought = (row: { result: Record<string, unknown> | null }) => JSON.parse(String(row.result?.raw)) as Record<string, any>;
const { confirmChatAction, retryChatAction } = await import('../actions/confirm.js');
const { askChatAction, getChatAction, leaveCard, moveChatAction } = await import('@domains/chat/actions/store.js');
const { planMark, startPart, partStopped } = await import('@domains/model/plan-parts.js');
const { CHAT_ACTION_OF } = await import('@platform/actions/catalog/chat.js');

const access = (): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: acts, desplegar: false } }],
});

describe.skipIf(!TEST_DATABASE_URL)('the parts of a plan, from the chat', () => {
  let drop: () => Promise<void>;
  let work: string;
  let conversation: string;
  let workspace: string;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    acts = true;
    for (const table of ['conversations', 'outbox', 'events', 'runs', 'external_refs', 'tasks', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db!.deleteFrom(table).execute();
    const connection = (
      await db!
        .insertInto('connections')
        .values({ integration: 'github', name: 'github', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: connection, code_connection_id: connection })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (await db!.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    work = (
      await db!
        .insertInto('works')
        .values({
          workspace_id: workspace,
          project_id: project,
          key: ITEM,
          title: 'Historial de pedidos',
          origin: 'assigned',
          state: 'in_progress',
          options: JSON.stringify({ planned: true }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db!
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: connection, kind: 'work', external_id: ITEM })
      .execute();
    const parts = [
      { title: 'La lista', state: 'merged', needs: [] },
      { title: 'Los filtros', state: 'pending', needs: [1] },
      { title: 'Exportar', state: 'pending', needs: [2] },
    ] as const;
    for (const [i, p] of parts.entries())
      await db!
        .insertInto('tasks')
        .values({ work_id: work, position: i + 1, title: p.title, body: `Detalle de ${p.title}`, depends_on: JSON.stringify(p.needs), state: p.state })
        .execute();
    conversation = (await db!.insertInto('conversations').values({ kind: 'item', repo: REPO }).returning('id').executeTakeFirstOrThrow()).id;
    await db!.insertInto('conversation_items').values({ conversation_id: conversation, item: ITEM, kind: 'issue' }).execute();
  });

  const PERSON = () => ({ session: { login: 'ana-dev', token: '' }, access: access() });
  const asked = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown> = {}, item = ITEM) => {
    const { id } = await askChatAction(db!, {
      conversationId: conversation,
      messageN: null,
      repo: REPO,
      item,
      name,
      action: CHAT_ACTION_OF[name]?.action ?? name,
      input,
      askedBy: 'ana-dev',
    });

    return id;
  };
  const ask = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown> = {}) => (await takeChatAction(await asked(name, input)))!;
  const fromWorkspace = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown> = {}) =>
    (await takeChatAction(await asked(name, input, `workspace:${workspace}`)))!;
  // On the plan as it is now, as if it had just been read.
  const changing = async (changes: PlanChange[]) => ({ plan: planMark((await planOfItem(REPO, ITEM))!).slice(0, 12), changes });
  const changeAll = async (changes: PlanChange[]) => ask('plan.change', await changing(changes));
  const change = async (one: PlanChange, more: Record<string, unknown> = {}) => ask('plan.change', { ...(await changing([one])), ...more });
  const changeFromWorkspace = async (one: PlanChange) => fromWorkspace('plan.change', { ...(await changing([one])), item: ITEM });
  // A card left pending, as before the chat did things at once (#1334).
  const left = async (one: PlanChange) => {
    const id = await asked('plan.change', await changing([one]));
    const card = await planChangeCard((await getChatAction(db!, id))!, PERSON());
    if ('why' in card) throw new Error(card.why);

    return (await leaveCard(db!, id, card.card, card.mark))!;
  };
  const confirm = (id: string) => confirmChatAction(PERSON(), id);
  const parts = async () =>
    (await db!.selectFrom('tasks').select(['position', 'title', 'depends_on']).where('work_id', '=', work).orderBy('position').execute()).map((t) => [
      t.position,
      t.title,
      t.depends_on,
    ]);
  const kinds = async () => (await db!.selectFrom('events').select('kind').where('entity_type', '=', 'task').orderBy('id').execute()).map((e) => e.kind);
  const reflected = async () => {
    const last = await db!.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectTasks').orderBy('id', 'desc').executeTakeFirst();

    return (last?.payload as { tasks: Array<{ position: number; title: string }> } | undefined)?.tasks.map((t) => [t.position, t.title]);
  };

  it('reads the plan, with which parts may change', async () => {
    const read = await ask('ronin', { path: '/api/read/plan' });

    expect(read).toMatchObject({ status: 'done', card: null });
    expect(brought(read).parts).toMatchObject([
      { part: 1, title: 'La lista', canChange: false },
      { part: 2, title: 'Los filtros', body: 'Detalle de Los filtros', dependsOn: [1], canChange: true },
      { part: 3, title: 'Exportar', canChange: true },
    ]);
  });

  it('adds one in the middle at once: the rest move, what they need too, and the tracker follows', async () => {
    // Act
    const card = await change({ kind: 'add', at: 2, title: 'El buscador', body: 'Busca por número', dependsOn: [1] });

    // Assert
    expect(card).toMatchObject({
      status: 'done',
      decidedBy: 'ana-dev',
      card: { title: 'Agregar la parte 2: El buscador', button: 'Agregar la parte', notes: ['Cambian de número: la 2 es la 3, la 3 es la 4.'] },
    });
    expect(card.card!.text!.value).toBe('El buscador\n\nBusca por número\n\nDepende de la parte 1.');
    expect(await parts()).toEqual([
      [1, 'La lista', []],
      [2, 'El buscador', [1]],
      [3, 'Los filtros', [1]],
      [4, 'Exportar', [3]],
    ]);
    expect(await kinds()).toEqual(['task.updated', 'task.updated', 'task.created']);
    expect(await reflected()).toEqual([
      [1, 'La lista'],
      [2, 'El buscador'],
      [3, 'Los filtros'],
      [4, 'Exportar'],
    ]);
  });

  it('shows on the card, and when it reads the plan, the requirements a part covers (#1355)', async () => {
    // Act
    const card = await change({ kind: 'add', title: 'El buscador', body: 'Busca por número', dependsOn: [], covers: ['R4'] });

    // Assert
    expect(card.card!.text!.value).toBe('El buscador\n\nBusca por número\n\nNo depende de otra parte.\n\nCubre R4 del spec.');
    expect(brought(await ask('ronin', { path: '/api/read/plan' })).parts).toMatchObject([{ covers: [] }, { covers: [] }, { covers: [] }, { covers: ['R4'] }]);
  });

  it('removes one in the middle, unless another needs it', async () => {
    // Act
    const needed = await change({ kind: 'remove', part: 2 });
    await change({ kind: 'edit', part: 3, title: 'Exportar a CSV', dependsOn: [1] });
    const card = await change({ kind: 'remove', part: 2 });

    // Assert
    expect(needed).toMatchObject({ status: 'refused', card: null });
    expect(needed.error).toContain('depende la parte 3');
    expect(card.card!.notes).toEqual(['Lo que se quita, si tiene un issue en el tracker, se cierra sin hacerse.', 'Cambian de número: la 3 es la 2.']);
    expect(card.status).toBe('done');
    expect(await parts()).toEqual([
      [1, 'La lista', []],
      [2, 'Exportar a CSV', [1]],
    ]);
    expect(await kinds()).toEqual(['task.updated', 'task.removed', 'task.updated']);
    expect(await reflected()).toEqual([
      [1, 'La lista'],
      [2, 'Exportar a CSV'],
    ]);
  });

  it('makes several at once, by the numbers that were read, on one card, and says how the plan is left (#1652)', async () => {
    // Act
    const card = await changeAll([
      { kind: 'remove', part: 2 },
      { kind: 'add', at: 3, ref: 'buscador', title: 'El buscador', body: 'Busca por número', dependsOn: [1] },
      { kind: 'edit', part: 3, title: 'Exportar a CSV', dependsOn: ['buscador'] },
      { kind: 'add', title: 'El aviso', body: 'Avisa al terminar', dependsOn: [3, 'buscador'] },
    ]);

    // Assert
    expect(card).toMatchObject({ status: 'done', card: { title: 'Cambiar el plan: 4 cambios', button: 'Cambiar el plan' } });
    expect(await parts()).toEqual([
      [1, 'La lista', []],
      [2, 'El buscador', [1]],
      [3, 'Exportar a CSV', [2]],
      [4, 'El aviso', [2, 3]],
    ]);
    expect(card.card!.text!.value).toContain('**Parte 2, nueva**\n\nEl buscador');
    expect(card.card!.text!.value).toContain('**Se quita la que era la parte 2**\n\nLos filtros');
    expect(card.result!.parts).toMatchObject([{ part: 1 }, { part: 2 }, { part: 3 }, { part: 4, title: 'El aviso' }]);
    expect(card.result!.plan).toBe(brought(await ask('ronin', { path: '/api/read/plan' })).plan);
  });

  it('moves parts up and down in one go, without two ever having the same number (#1652)', async () => {
    // Arrange
    await changeAll([
      { kind: 'add', title: 'Cuatro', body: 'Su detalle', dependsOn: [] },
      { kind: 'add', title: 'Cinco', body: 'Su detalle', dependsOn: [] },
      { kind: 'add', title: 'Seis', body: 'Su detalle', dependsOn: [] },
    ]);

    // Act: 2 and 3 go up, 6 goes down.
    const card = await changeAll([
      { kind: 'add', at: 2, title: 'Nueva', body: 'Su detalle', dependsOn: [] },
      { kind: 'remove', part: 4 },
      { kind: 'remove', part: 5 },
    ]);

    // Assert
    expect(card.status).toBe('done');
    expect((await parts()).map(([n, title]) => [n, title])).toEqual([
      [1, 'La lista'],
      [2, 'Nueva'],
      [3, 'Los filtros'],
      [4, 'Exportar'],
      [5, 'Seis'],
    ]);
  });

  it('makes none of them when one can’t be, naming it (#1652)', async () => {
    // Act
    const card = await changeAll([
      { kind: 'edit', part: 3, title: 'Exportar a CSV' },
      { kind: 'edit', part: 1, title: 'Otra lista' },
    ]);

    // Assert
    expect(card).toMatchObject({ status: 'refused', card: null });
    expect(card.error).toMatch(/^No se hizo ningún cambio\. Cambio 2: La parte 1 ya empezó/);
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros', 'Exportar']);
    expect(await kinds()).toEqual([]);
  });

  it('leaves the plan whole when the last write fails halfway (#1652)', async () => {
    // Arrange: the new part, which goes in after the rest moved, doesn't.
    await sql`alter table tasks add constraint no_new_one check (title <> 'Falla')`.execute(db!);
    const before = await parts();

    // Act
    const card = await changeAll([
      { kind: 'edit', part: 2, title: 'Otros filtros' },
      { kind: 'add', at: 2, title: 'Falla', body: 'Su detalle', dependsOn: [] },
    ]);
    await sql`alter table tasks drop constraint no_new_one`.execute(db!);

    // Assert
    expect(card.status).toBe('failed');
    expect(await parts()).toEqual(before);
    expect(await kinds()).toEqual([]);
  });

  it('refuses numbers read on another plan, and asks to read it again (#1652)', async () => {
    // Arrange
    const old = await changing([{ kind: 'remove', part: 3 }]);
    await change({ kind: 'add', at: 2, title: 'El buscador', body: 'Busca', dependsOn: [] });

    // Act
    const card = await ask('plan.change', old);

    // Assert
    expect(card.status).toBe('refused');
    expect(card.error).toContain('Vuelve a leerlo');
    expect(await parts()).toHaveLength(4);
  });

  it('still shows a card kept from when parts were changed one by one, closed if it could be pressed (#1652)', async () => {
    // Arrange
    const kept = async (status: 'done' | 'failed') => {
      const { id } = await askChatAction(db!, {
        conversationId: conversation,
        messageN: null,
        repo: REPO,
        item: ITEM,
        name: 'plan.edit-part',
        action: 'plan-edit-part',
        input: { part: 2, title: 'Otros filtros' },
        askedBy: 'ana-dev',
      });
      const card = { title: 'Cambiar la parte 2: Los filtros', button: 'Cambiar la parte', text: { label: 'Cómo queda', value: 'Otros filtros' }, notes: [] };

      return (await moveChatAction(db!, id, ['asking'], status, { card }))!;
    };

    // Act
    const [done, failed] = [await kept('done'), await kept('failed')].map((row) => chatActionView(row, 'ana-dev'));

    // Assert
    expect(done).toMatchObject({ status: 'done', title: 'Cambiar la parte 2: Los filtros', text: { value: 'Otros filtros' }, outcome: 'Hecho.' });
    expect(failed).toMatchObject({ status: 'cancelled', title: 'Cambiar la parte 2: Los filtros', canConfirm: false });
    expect(failed!.outcome).toContain('Pídelo otra vez');
  });

  it('leaves a card stale once the plan moved: its number may be another part’s', async () => {
    // Arrange
    const stale = await left({ kind: 'edit', part: 3, title: 'Exportar a CSV' });
    await change({ kind: 'add', at: 2, title: 'El buscador', body: 'Busca', dependsOn: [] });

    // Act
    const done = await confirm(stale.id);

    // Assert
    expect([done.status, done.view.status]).toEqual([409, 'stale']);
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'El buscador', 'Los filtros', 'Exportar']);
  });

  it('doesn’t change one ronin is about to start, or has a run on, also with the card already there', async () => {
    // Arrange
    const target = 14;
    const card = await left({ kind: 'edit', part: 2, title: 'Otros filtros' });

    // Act
    const wrong = await startPart(db!, REPO, target, 1, 'Exportar');
    const right = await startPart(db!, REPO, target, 1, 'Los filtros');
    const starting = await confirm(card.id);
    await partStopped(db!, REPO, target);
    const free = await change({ kind: 'edit', part: 2, title: 'Otros filtros' });
    await db!
      .insertInto('runs')
      .values({
        run_id: '20261223T100000-implement-slice-14-ab12',
        day: '2026-12-23',
        repo: REPO,
        task_type: 'implement-slice',
        label: 'issue #14',
        work_id: work,
        slice_index: 1,
        account: 'northwind',
        worktree: '/w',
        pid: process.pid,
        started_at: new Date().toISOString(),
      })
      .execute();
    const running = await change({ kind: 'edit', part: 2, title: 'Otros filtros' });

    // Assert
    expect([wrong, right]).toEqual([false, true]);
    expect(starting).toMatchObject({ status: 409, view: { status: 'stale' } });
    expect(starting.error).toContain('La parte 2 ya empezó');
    expect([free.status, running.status]).toEqual(['done', 'refused']);
  });

  it('tries a failed one again at once, but not on a plan that moved', async () => {
    // Arrange
    const failed = async () => {
      const id = await asked('plan.change', await changing([{ kind: 'remove', part: 3 }]));
      const mark = planMark((await planOfItem(REPO, ITEM))!);
      await moveChatAction(db!, id, ['asking'], 'running', {
        decidedBy: 'ana-dev',
        card: { title: 'Quitar la parte 3', button: 'Quitar la parte', notes: [] },
        headSha: mark,
      });
      await moveChatAction(db!, id, ['running'], 'failed', { error: 'Algo falló' });

      return id;
    };
    const old = await failed();
    const same = await failed();

    // Act
    const done = await retryChatAction(PERSON(), same);
    const moved = await retryChatAction(PERSON(), old);

    // Assert
    expect(done).toMatchObject({ status: 200, view: { status: 'done' } });
    expect(moved.status).toBe(409);
    expect(moved.error).toContain('El plan cambió');
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros']);
  });

  it('reads and changes the plan of the spec the workspace’s chat names, on a card that links to it (#1608)', async () => {
    // Act
    const read = await fromWorkspace('ronin', { path: `/api/read/plan?item=${ITEM}` });
    const added = await changeFromWorkspace({ kind: 'add', title: 'El buscador', body: 'Busca por número', dependsOn: [1] });
    const edited = await changeFromWorkspace({ kind: 'edit', part: 3, title: 'Exportar a CSV' });
    const removed = await changeFromWorkspace({ kind: 'remove', part: 4 });

    // Assert
    expect(brought(read).parts).toHaveLength(3);
    expect(added).toMatchObject({
      status: 'done',
      item: ITEM,
      card: { title: 'Agregar la parte 4: El buscador', item: { id: ITEM, title: 'Historial de pedidos' } },
    });
    expect([edited.status, removed.status]).toEqual(['done', 'done']);
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros', 'Exportar a CSV']);
  });

  it('tries again one asked in the workspace’s chat, on the same plan (#1608)', async () => {
    // Arrange
    const id = await asked('plan.change', { ...(await changing([{ kind: 'remove', part: 3 }])), item: ITEM, from: 'workspace' });
    await moveChatAction(db!, id, ['asking'], 'running', {
      decidedBy: 'ana-dev',
      card: { title: 'Quitar la parte 3', button: 'Quitar la parte', notes: [] },
      headSha: planMark((await planOfItem(REPO, ITEM))!),
    });
    await moveChatAction(db!, id, ['running'], 'failed', { error: 'Algo falló' });

    // Act
    const done = await retryChatAction(PERSON(), id);

    // Assert
    expect(done).toMatchObject({ status: 200, view: { status: 'done', item: { id: ITEM } } });
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros']);
  });

  it('refuses from the workspace’s chat what names no issue, one without a plan, a part that started, or without permission (#1608)', async () => {
    // Act
    const unnamed = await fromWorkspace('ronin', { path: '/api/read/plan' });
    const unseen = await fromWorkspace('ronin', { path: `/api/read/plan?item=${REPO}#99` });
    const loose = await fromWorkspace('ronin', { path: `/api/read/plan?item=${LOOSE}` });
    const started = await changeFromWorkspace({ kind: 'edit', part: 1, title: 'Otra lista' });
    const elsewhere = await change({ kind: 'remove', part: 3 }, { item: LOOSE });
    acts = false;
    const reader = await changeFromWorkspace({ kind: 'remove', part: 3 });

    // Assert
    expect([unnamed, unseen, loose, started, elsewhere, reader].map((row) => row.status)).toEqual(Array(6).fill('refused'));
    expect(unnamed.error).toContain('item');
    expect(unseen.error).toContain('no existe');
    expect(loose.error).toBe('Este trabajo no tiene un plan con partes.');
    expect(started.error).toContain('ya empezó');
    expect(elsewhere.error).toContain('Desde aquí se hace con el issue de esta página');
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros', 'Exportar']);
  });

  it('refuses who can’t act in the repository, and a work that ended', async () => {
    // Act
    await db!.updateTable('works').set({ state: 'done' }).execute();
    const ended = await change({ kind: 'remove', part: 3 });
    acts = false;
    const reader = await change({ kind: 'remove', part: 3 });

    // Assert
    expect(ended.error).toContain('ya terminó');
    expect(reader.error).toMatch(/^No tienes permiso/);
  });
});
