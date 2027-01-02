import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';
import { getBrief } from '@domains/chat/brief/store.js';
import { addMessage, getConversation, listMessages } from '@domains/chat/store.js';
import type { BriefJob } from '../queue.js';
import type { BriefView } from '../routes.js';
import type { TaskPageView, TasksView } from '../tasks/view.js';

// What a person asks for at its hour (#961): done once when it's due, in the
// conversation of their brief, and told as they want it.

const SHOP = 'northwind/shoppingcart';
const ADMIN = 'northwind/backoffice';
const ANA = 'ana-dev';
const LUIS = 'luis-dev';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'northwind/backoffice' }],
}));
// Ana acts in both; Luis, only in the shop; whoever else, only looks.
const accessOf = vi.hoisted(() => (login: string): Access => {
  const perms = (acciones: boolean) => ({ notas: true, aprobar: acciones, acciones, desplegar: false });
  const acts = login === 'ana-dev' || login === 'luis-dev' || login === 'admin-dev';

  return {
    admin: login === 'admin-dev',
    repos: [
      { repo: 'northwind/shoppingcart', role: 'todo', perms: perms(acts) },
      ...(login === 'ana-dev' ? [{ repo: 'northwind/backoffice', role: 'todo' as const, perms: perms(true) }] : []),
    ],
  };
});
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async () => null,
  filesContext: async () => null,
  offeredTo: async () => ({ actions: [], why: () => 'No.' }),
}));
const wakes = vi.hoisted(() => ({ wake: vi.fn(async () => true) }));
vi.mock('@domains/chat/lifecycle.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@domains/chat/lifecycle.js')>()), ...wakes }));
const mails = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: { to: string; subject: string }) => {}) }));
vi.mock('@platform/notify/notifier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/notify/notifier.js')>()),
  mailEnabled: () => true,
  sendMail: mails.sendMail,
}));
vi.mock('@domains/access/team-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team-store.js')>()),
  readMember: async () => ({ email: 'persona@gmail.com' }),
}));

const { config } = await import('@platform/config/config.js');
const { scheduleBriefs } = await import('../send.js');
const { followTasks } = await import('../tasks/follow.js');
const { outcomeOf } = await import('../tasks/settle.js');
const { runBrief } = await import('../run.js');
const { briefRoutes } = await import('../routes.js');
const { takeChatAction } = await import('@apps/api/dashboard/chat/actions/take.js');

// At 8 there, with today being any day.
const WEDNESDAY = new Date('2026-12-16T14:00:00Z');
const FRIDAY = new Date('2026-12-18T14:00:00Z');
const TASK = {
  title: 'Errores nuevos',
  ask: 'Revisa los errores nuevos.',
  days: [1, 2, 3, 4, 5],
  at: '08:00',
  repo: null,
  proposes: true,
  tell: 'found',
  mail: false,
  enabled: true,
};

describe('how a run ended, by its first line', () => {
  it.each([
    ['**Dos errores nuevos en el pago**\n\nDetalle', { status: 'found', summary: 'Dos errores nuevos en el pago' }],
    ['**Sin novedades:** revisé los errores de hoy.\n', { status: 'none', summary: 'Revisé los errores de hoy.' }],
    ['Sin novedades', { status: 'none', summary: 'Sin novedades' }],
  ])('%s', (text, expected) => {
    // Act
    const outcome = outcomeOf(text);

    // Assert
    expect(outcome).toEqual(expected);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the tasks at their hour', () => {
  let drop: () => Promise<void>;
  let workspace = '';

  beforeAll(async () => {
    Object.assign(config, { timezone: 'America/Tegucigalpa' });
    ({ db, drop } = await testDb());
    workspace = String(
      (await db!.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id,
    );
    await db!
      .insertInto('projects')
      .values([
        { workspace_id: workspace, repo: SHOP, config: '{}' },
        { workspace_id: workspace, repo: ADMIN, config: '{}' },
      ])
      .execute();
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await db!.deleteFrom('jobs').execute();
    await db!.deleteFrom('brief_tasks').execute();
    await db!.deleteFrom('briefs').execute();
    await db!.deleteFrom('conversations').execute();
  });

  async function call<T>(login: string, method: string, path = '', body?: object): Promise<{ status: number; body: T }> {
    const res = await briefRoutes().request(
      path || '/',
      { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) },
      { session: { login, token: 't' }, access: accessOf(login), scope: { current: 'tienda' } } as never,
    );

    return { status: res.status, body: (await res.json()) as T };
  }

  // Written long ago: due whenever its hour comes.
  async function made(login: string, patch: object = {}): Promise<string> {
    const { body } = await call<TaskPageView>(login, 'POST', '/tasks', { ...TASK, ...patch });
    await db!.updateTable('brief_tasks').set({ last_day: '2026-12-15' }).where('id', '=', body.id).execute();

    return body.id;
  }

  const jobs = () => db!.selectFrom('jobs').select(['id', 'status', 'payload']).where('kind', '=', 'brief').orderBy('id').execute();
  const pageOf = async (login: string, id: string) => (await call<TaskPageView>(login, 'GET', `/tasks/${id}`)).body;
  const talkOf = async (login: string) => {
    const conversation = (await getBrief(db!, workspace, login))!.conversationId!;

    return { conversation, messages: (await listMessages(db!, conversation, login)).messages };
  };

  // The last job up to its end, with what the agent says; null, when it fails.
  async function answered(login: string, text: string | null): Promise<string> {
    const { id, payload } = (await jobs()).at(-1)!;
    wakes.wake.mockImplementationOnce(async () => {
      const { conversation, messages } = await talkOf(login);
      const asked = messages.filter((m) => m.kind === 'person').at(-1)!;
      await addMessage(db!, (await getConversation(db!, conversation))!, {
        kind: 'ronin',
        sessionLogin: login,
        replyTo: asked.n,
        text: text ?? 'x',
        status: text === null ? 'failed' : 'done',
      });
      await db!.updateTable('conversation_messages').set({ status: 'done' }).where('n', '=', asked.n).execute();

      return true;
    });
    await db!.updateTable('jobs').set({ status: 'running' }).where('id', '=', id).execute();
    const status = await runBrief(db!, payload as BriefJob, 1).then(
      () => 'done' as const,
      () => 'failed' as const,
    );
    await db!.updateTable('jobs').set({ status, finished_at: new Date().toISOString() }).where('id', '=', id).execute();

    return (await talkOf(login)).messages.filter((m) => m.kind === 'person').at(-1)!.text;
  }

  it('are only their own, of who acts there, and start with the next hour', async () => {
    // Act
    const created = await call<TaskPageView>(ANA, 'POST', '/tasks', { ...TASK, days: [5, 1, 5] });
    const his = await call(LUIS, 'GET', `/tasks/${created.body.id}`);
    const denied = await call('otra-persona', 'POST', '/tasks', TASK);
    const elsewhere = await call(LUIS, 'POST', '/tasks', { ...TASK, repo: ADMIN });
    const noDays = await call(ANA, 'POST', '/tasks', { ...TASK, days: [] });
    await followTasks(db!);
    const list = await call<TasksView>(ANA, 'GET', '/tasks');

    // Assert
    expect(created.body).toMatchObject({ title: 'Errores nuevos', days: [1, 5], runs: [], next: expect.stringMatching(/^\d{4}/) });
    expect([his.status, denied.status, elsewhere.status, noDays.status]).toEqual([404, 403, 409, 400]);
    expect(list.body).toMatchObject({ tasks: [{ last: null }], repos: [SHOP, ADMIN], mailTo: 'persona@gmail.com' });
  });

  it('runs what was missed once, also without a brief, and tells what it found', async () => {
    // Arrange
    const id = await made(ANA, { mail: true });

    // Act
    await followTasks(db!, FRIDAY);
    await followTasks(db!, FRIDAY);
    const text = await answered(ANA, '**Un error nuevo en el pago**\n\nDesde ayer.');
    await followTasks(db!, FRIDAY);
    const page = await pageOf(ANA, id);
    const brief = await call<BriefView>(ANA, 'GET');
    const asked = (await talkOf(ANA)).messages.find((m) => m.kind === 'person')!;

    // Assert
    expect(await jobs()).toHaveLength(1);
    expect(text).toContain('Revisa los errores nuevos.');
    expect(text).toContain(`${SHOP}, ${ADMIN}`);
    expect(asked.offered).toContainEqual({ action: 'propose-issues', item: `workspace:${workspace}` });
    expect(page.runs).toMatchObject([{ status: 'found', summary: 'Un error nuevo en el pago' }]);
    expect(brief.body).toMatchObject({ enabled: false, unread: true, task: 'Errores nuevos' });
    expect(mails.sendMail.mock.calls.map(([mail]) => mail)).toMatchObject([{ to: 'persona@gmail.com', subject: 'Errores nuevos: Un error nuevo en el pago' }]);
  });

  it('says nothing when there is nothing new, and only informs when it is asked to', async () => {
    // Arrange
    const id = await made(ANA, { mail: true, proposes: false });

    // Act
    await followTasks(db!, WEDNESDAY);
    const text = await answered(ANA, '**Sin novedades:** los errores de hoy.');
    const page = await pageOf(ANA, id);
    const brief = await call<BriefView>(ANA, 'GET');
    const asked = (await talkOf(ANA)).messages.find((m) => m.kind === 'person')!;

    // Assert
    expect(text).toContain('solo informa');
    expect(asked.offered!.some((o) => o.action === 'propose-issues')).toBe(false);
    expect(page.runs).toMatchObject([{ status: 'none', summary: 'Los errores de hoy.' }]);
    expect(brief.body).toMatchObject({ unread: false, task: null });
    expect(mails.sendMail).not.toHaveBeenCalled();
  });

  it('goes one at a time of each person, with the brief', async () => {
    // Arrange
    await call(ANA, 'PATCH', '/', { enabled: true });
    await db!.updateTable('briefs').set({ last_day: null }).execute();
    await made(ANA);
    await made(ANA, { title: 'Builds que fallan' });
    await made(LUIS, { title: 'La de Luis' });
    const titles = async () => (await jobs()).map(({ payload }) => (payload as BriefJob).login);

    // Act
    await followTasks(db!, WEDNESDAY);
    const first = await titles();
    const early = await scheduleBriefs(db!, WEDNESDAY);
    await db!.updateTable('jobs').set({ status: 'done' }).execute();
    const later = await scheduleBriefs(db!, WEDNESDAY);
    await followTasks(db!, WEDNESDAY);

    // Assert
    expect(first.sort()).toEqual([ANA, LUIS]);
    expect(early).toEqual([]);
    expect(later).toEqual([ANA]);
    expect(await titles()).toHaveLength(3);
  });

  it('runs now once, and not in pause by itself', async () => {
    // Arrange
    const id = await made(ANA, { enabled: false });

    // Act
    await followTasks(db!, WEDNESDAY);
    const before = await jobs();
    const run = await call<TaskPageView>(ANA, 'POST', `/tasks/${id}/run`);
    const again = await call(ANA, 'POST', `/tasks/${id}/run`);

    // Assert
    expect(before).toEqual([]);
    expect(run.body).toMatchObject({ next: null, runs: [{ status: 'running' }] });
    expect(again.status).toBe(409);
    expect(await jobs()).toHaveLength(1);
  });

  it('waits for its other attempts before saying it failed', async () => {
    // Arrange
    const id = await made(ANA);
    await followTasks(db!, WEDNESDAY);
    await answered(ANA, null);

    // Act
    await followTasks(db!, WEDNESDAY);
    const waiting = await pageOf(ANA, id);
    const last = (await jobs()).at(-1)!;
    await db!
      .updateTable('jobs')
      .set({ payload: JSON.stringify({ ...(last.payload as BriefJob), attempt: 3 }) })
      .execute();
    await followTasks(db!, WEDNESDAY);
    const failed = await pageOf(ANA, id);

    // Assert
    expect(waiting.runs).toMatchObject([{ status: 'running' }]);
    expect(failed.runs).toMatchObject([{ status: 'failed', summary: 'No se pudo hacer: el agente no respondió.' }]);
  });

  it('says it when they no longer act in its repository', async () => {
    // Arrange
    const id = await made(LUIS);
    await db!.updateTable('brief_tasks').set({ repo: ADMIN }).where('id', '=', id).execute();

    // Act
    await followTasks(db!, WEDNESDAY);
    const page = await pageOf(LUIS, id);

    // Assert
    expect(page.runs).toMatchObject([{ status: 'failed', summary: `No se pudo hacer: ya no hay acceso para actuar en ${ADMIN}.` }]);
    expect(await jobs()).toEqual([]);
  });

  it('starts over with the next hour when it is moved or resumed', async () => {
    // Arrange
    const id = await made(ANA, { enabled: false });

    // Act
    await call(ANA, 'PATCH', `/tasks/${id}`, { enabled: true });
    await followTasks(db!);

    // Assert
    expect(await jobs()).toEqual([]);
  });

  describe('from the chat', () => {
    async function asks(login: string, input: Record<string, unknown>) {
      const conversation = (await call<BriefView>(login, 'PATCH', '/', { enabled: true })).body.conversation!;
      const row = await askChatAction(db!, {
        conversationId: conversation,
        messageN: null,
        repo: SHOP,
        item: `workspace:${workspace}`,
        name: 'tasks.change',
        action: 'task-change',
        input,
        askedBy: login,
      });
      await takeChatAction(row.id);

      return (await getChatAction(db!, row.id))!;
    }

    it('are made, changed and taken out, each with its card', async () => {
      // Arrange
      const { title, ask, at } = TASK;

      // Act
      const incomplete = await asks(ANA, { title, ask });
      const made = await asks(ANA, { title, ask, days: [1], at });
      const id = (made.result as { task: string }).task;
      const changed = await asks(ANA, { id, days: [1, 3], tell: 'always' });
      const his = await asks(LUIS, { id, remove: true });
      const listed = await asks(ANA, {});
      const removed = await asks(ANA, { id, remove: true });
      const left = await call<TasksView>(ANA, 'GET', '/tasks');

      // Assert
      expect(incomplete.status).toBe('refused');
      expect(made).toMatchObject({
        status: 'done',
        card: { title: 'Programar una tarea', text: { value: expect.stringContaining('- Cada lunes, a las 08:00') } },
      });
      expect(changed.card!.text!.value).toContain('- Cada lunes y miércoles, a las 08:00');
      expect(his.status).toBe('refused');
      expect(listed.result).toMatchObject({ tasks: [{ id, title, days: [1, 3], tell: 'always' }] });
      expect(removed).toMatchObject({ status: 'done', card: { title: 'Eliminar una tarea programada' } });
      expect(left.body.tasks).toEqual([]);
    });
  });
});
