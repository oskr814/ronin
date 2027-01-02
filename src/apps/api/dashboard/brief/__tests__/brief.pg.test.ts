import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';
import { getBrief } from '@domains/chat/brief/store.js';
import { addMessage, getConversation, listMessages } from '@domains/chat/store.js';
import type { BriefView } from '../routes.js';
import type { Decided } from '../decide.js';

// The morning's brief by the API (#961): asked for at each person's hour
// with what they see, and the issues it proposes, decided once for everyone.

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
vi.mock('@platform/config/reach.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/reach.js')>()),
  install: () => ({ takes: 'assigned' }),
}));
vi.mock('@domains/model/tracker-work.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/tracker-work.js')>()),
  otherTracker: async () => null,
}));
// Ana acts in both; Luis, only in the shop; whoever else, only looks.
const accessOf = vi.hoisted(() => (login: string): Access => {
  const perms = (acciones: boolean) => ({ notas: true, aprobar: acciones, acciones, desplegar: false });
  const acts = login === 'ana-dev' || login === 'luis-dev';

  return {
    admin: false,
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
const made = vi.hoisted(() => ({
  createIssueFor: vi.fn(async (_s: unknown, entry: { productRepo: string }, raw: { title: string }, _wake?: unknown, _since?: Date) => {
    if (raw.title.startsWith('Falla')) throw new Error('GitHub no responde');

    return { id: `${entry.productRepo}#41`, number: 41, url: 'https://github.com/x', after: 'none' };
  }),
}));
vi.mock('@apps/api/dashboard/items/create-issue.js', () => made);
const wakes = vi.hoisted(() => ({ wake: vi.fn(async () => true) }));
vi.mock('@domains/chat/lifecycle.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@domains/chat/lifecycle.js')>()), ...wakes }));

const { config } = await import('@platform/config/config.js');
const { scheduleBriefs } = await import('../send.js');
const { briefRoutes } = await import('../routes.js');
const { takeChatAction } = await import('@apps/api/dashboard/chat/actions/take.js');
const { chatRoutes } = await import('@apps/api/dashboard/chat/routes.js');
const { offeredFor } = await import('@apps/api/dashboard/chat/offered.js');

// Wednesday and Thursday, at 8 there.
const WEDNESDAY = new Date('2026-12-16T14:00:00Z');
const THURSDAY = new Date('2026-12-17T14:00:00Z');

describe.skipIf(!TEST_DATABASE_URL)('the morning’s brief', () => {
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
    await db!.deleteFrom('proposed_issues').execute();
    await db!.deleteFrom('briefs').execute();
    await db!.deleteFrom('conversations').execute();
  });

  async function call<T>(login: string, method: string, path = '/', body?: object): Promise<{ status: number; body: T }> {
    const res = await briefRoutes().request(
      path,
      { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) },
      { session: { login, token: 't' }, access: accessOf(login), scope: { current: 'tienda' } } as never,
    );

    return { status: res.status, body: (await res.json()) as T };
  }

  // On since before the day it's asked for.
  async function on(login: string): Promise<string> {
    const { body } = await call<BriefView>(login, 'PATCH', '/', { enabled: true });
    await db!.updateTable('briefs').set({ last_day: null }).where('login', '=', login).execute();

    return body.conversation!;
  }

  // What the agent asks for in that conversation, answering its last message.
  async function proposes(login: string, conversation: string, input: Record<string, unknown>) {
    const { messages } = await listMessages(db!, conversation, login);
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: messages.filter((m) => m.kind === 'person').at(-1)?.n ?? null,
      repo: SHOP,
      item: `workspace:${workspace}`,
      name: 'issues.propose',
      action: 'propose-issues',
      input,
      askedBy: login,
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const issue = (title: string, more: object = {}) => ({ repo: SHOP, title, body: '## Qué pasa', reason: '212 veces desde ayer', ...more });
  const openOf = async (login: string) => (await call<BriefView>(login, 'GET')).body.open;

  it('is off until the person turns it on, and only for who acts there', async () => {
    // Act
    const before = await call<BriefView>(ANA, 'GET');
    const denied = await call(`otra-persona`, 'PATCH', '/', { enabled: true });
    const after = await call<BriefView>(ANA, 'PATCH', '/', { enabled: true, at: '07:30' });
    const { messages } = await listMessages(db!, after.body.conversation!, ANA);

    // Assert
    expect(before.body).toMatchObject({ can: true, enabled: false, at: '08:00', conversation: null });
    expect(denied.status).toBe(403);
    expect(after.body).toMatchObject({ enabled: true, at: '07:30' });
    expect(messages).toMatchObject([{ kind: 'system', status: 'notice', text: expect.stringContaining('a las 07:30') }]);
  });

  it('asks once a day for each one’s, with the repositories they see, and only reads and proposes', async () => {
    // Arrange
    const ana = await on(ANA);
    const luis = await on(LUIS);

    // Act
    const sent = [await scheduleBriefs(db!, WEDNESDAY), await scheduleBriefs(db!, WEDNESDAY)];
    const [hers, his] = await Promise.all([listMessages(db!, ana, ANA), listMessages(db!, luis, LUIS)]);

    // Assert
    expect(sent).toEqual([[ANA, LUIS], []]);
    expect(wakes.wake).toHaveBeenCalledTimes(2);
    const asked = [hers, his].map(({ messages }) => messages.at(-1)!);
    expect(asked.map((m) => m.text.includes(ADMIN))).toEqual([true, false]);
    expect(asked[0]).toMatchObject({ status: 'queued', event: { code: 'brief', data: { day: '2026-12-16' } } });
    expect(asked[0]!.offered?.map((o) => o.action).sort()).toEqual(['propose-issues', 'read.item', 'ronin']);
  });

  it('tells the next one what the last one said and what was decided, in a context of its own', async () => {
    // Arrange
    const conversation = await on(ANA);
    await scheduleBriefs(db!, WEDNESDAY);
    const opened = (await getConversation(db!, conversation))!;
    const asked = (await listMessages(db!, conversation, ANA)).messages.at(-1)!;
    await proposes(ANA, conversation, { issues: [issue('El pago falla')] });
    await call(ANA, 'POST', '/proposals', { discard: (await openOf(ANA)).map((p) => p.id) });
    await addMessage(db!, opened, { kind: 'ronin', sessionLogin: ANA, replyTo: asked.n, text: 'El pago falla desde ayer.', status: 'done' });
    await db!.updateTable('conversation_messages').set({ status: 'done' }).where('n', '=', asked.n).execute();

    // Act
    await scheduleBriefs(db!, THURSDAY);
    const { messages } = await listMessages(db!, conversation, ANA);
    const session = await db!.selectFrom('conversation_sessions').selectAll().where('conversation_id', '=', conversation).executeTakeFirstOrThrow();

    // Assert
    const next = messages.at(-1)!;
    expect(next.text).toContain('El pago falla desde ayer.');
    expect(next.text).toContain('descartado · El pago falla');
    expect(session.context_from).toBe(next.n - 1);
  });

  it('skips the day of who lost access or whose last one still waits', async () => {
    // Arrange
    await on(ANA);
    await scheduleBriefs(db!, WEDNESDAY);

    // Act
    const sent = await scheduleBriefs(db!, THURSDAY);

    // Assert
    expect(sent).toEqual([]);
    expect((await getBrief(db!, workspace, ANA))?.lastDay).toBe('2026-12-17');
  });

  it('creates the marked ones in the name of who decides, and discards the rest, for everyone', async () => {
    // Arrange
    const conversation = await on(ANA);
    await on(LUIS);
    const row = await proposes(ANA, conversation, { issues: [issue('El pago falla'), issue('El reporte se corta')] });
    const [second, first] = await openOf(LUIS);

    // Act
    const decided = await call<Decided>(LUIS, 'POST', '/proposals', { create: [first!.id], discard: [second!.id] });
    const late = await call<Decided>(ANA, 'POST', '/proposals', { create: [first!.id, second!.id] });
    const chat = (await (
      await chatRoutes().request(`/?conversation=${conversation}`, {}, {
        session: { login: ANA, token: 't' },
        access: accessOf(ANA),
        scope: { current: 'tienda' },
      } as never)
    ).json()) as { actions: Array<{ proposals: unknown[] }> };

    // Assert
    expect(row).toMatchObject({ status: 'done', result: { proposals: [expect.any(String), expect.any(String)] } });
    expect(made.createIssueFor).toHaveBeenCalledTimes(1);
    expect(made.createIssueFor.mock.calls[0]![0]).toMatchObject({ login: LUIS });
    expect(made.createIssueFor.mock.calls[0]![2]).toMatchObject({ title: first!.title, after: 'none', key: `proposal-${first!.id}` });
    expect(decided.body.proposals.map((p) => p.status).sort()).toEqual(['created', 'discarded']);
    expect(late.body.proposals.every((p) => p.by === LUIS)).toBe(true);
    expect(chat.actions[0]!.proposals).toMatchObject([{ status: 'created', issue: { ref: '#41' }, canDecide: false }, { status: 'discarded' }]);
  });

  it('leaves them to decide again when one could not be created, and a retry looks for what the first made', async () => {
    // Arrange
    const conversation = await on(ANA);
    await proposes(ANA, conversation, { issues: [issue('Falla al crear'), issue('El reporte se corta')] });
    const open = await openOf(ANA);
    const fails = open.find((p) => p.title.startsWith('Falla'))!;
    const other = open.find((p) => p !== fails)!;

    // Act
    const first = await call<Decided>(ANA, 'POST', '/proposals', { create: [fails.id], discard: [other.id] });
    await call<Decided>(ANA, 'POST', '/proposals', { create: [fails.id] });

    // Assert
    expect(first.body.error).toContain('No se pudo crear «Falla al crear»');
    expect(first.body.proposals.map((p) => p.status)).toEqual(['open', 'open']);
    expect(made.createIssueFor.mock.calls.map((c) => c[4])).toEqual([undefined, expect.any(Date)]);
  });

  it('refuses one already decided, one of a repository where they cannot act, and one proposed outside a brief', async () => {
    // Arrange
    const conversation = await on(LUIS);
    await proposes(LUIS, conversation, { issues: [issue('El pago falla')] });
    const [had] = await openOf(LUIS);
    await call(LUIS, 'POST', '/proposals', { discard: [had!.id] });
    const { startConversation } = await import('@domains/chat/store.js');
    const plain = await startConversation(db!, { workspaceId: workspace, owner: LUIS, repo: SHOP, text: 'Otra' });

    // Act
    const again = await proposes(LUIS, conversation, { issues: [issue('El pago falla', { id: had!.id })] });
    const worse = await proposes(LUIS, conversation, { issues: [issue('El pago falla', { id: had!.id, worse: 'El triple que ayer' })] });
    const elsewhere = await proposes(LUIS, conversation, { issues: [issue('Otro', { repo: ADMIN })] });
    const outside = await proposes(LUIS, plain.id, { issues: [issue('Otro')] });

    // Assert
    expect([again.status, worse.status, elsewhere.status, outside.status]).toEqual(['refused', 'done', 'refused', 'refused']);
    expect(again.error).toContain('se descartó');
    expect(await openOf(LUIS)).toMatchObject([{ id: had!.id, reason: 'El triple que ayer' }]);
  });

  it('asks the agent to look at what another brief proposed meanwhile', async () => {
    // Arrange
    const ana = await on(ANA);
    const luis = await on(LUIS);
    await scheduleBriefs(db!, WEDNESDAY);
    await proposes(ANA, ana, { issues: [issue('El pago falla')] });

    // Act
    const same = await proposes(LUIS, luis, { issues: [issue('Error al pagar')] });
    const checked = await proposes(LUIS, luis, { checked: true, issues: [issue('El carrito tarda')] });

    // Assert
    expect(same).toMatchObject({ status: 'refused', error: expect.stringContaining('El pago falla') });
    expect(checked.status).toBe('done');
  });

  it('offers to propose issues only in the conversation of the brief', async () => {
    // Arrange
    const brief = (await getConversation(db!, await on(ANA)))!;
    const { startConversation } = await import('@domains/chat/store.js');
    const plain = await startConversation(db!, { workspaceId: workspace, owner: ANA, repo: SHOP, text: 'Otra' });

    // Act
    const offered = await Promise.all([brief, plain].map((c) => offeredFor({ login: ANA, access: accessOf(ANA) }, c)));

    // Assert
    expect(offered.map((list) => list!.some((o) => o.action === 'propose-issues'))).toEqual([true, false]);
  });
});
