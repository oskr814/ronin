import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';
import { getBrief } from '@domains/chat/brief/store.js';
import { addMessage, getConversation, listMessages } from '@domains/chat/store.js';
import type { BriefView } from '../routes.js';
import type { Decided } from '../decide.js';
import type { FollowingView } from '../following.js';
import type { MainState } from '@platform/integrations/github/main-branch.js';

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
const made = vi.hoisted(() => ({
  createIssueFor: vi.fn(async (_s: unknown, entry: { productRepo: string }, raw: { title: string }, _wake?: unknown, _since?: Date) => {
    if (raw.title.startsWith('Falla')) throw new Error('GitHub no responde');

    return { id: `${entry.productRepo}#41`, number: 41, url: 'https://github.com/x', after: 'none' };
  }),
}));
vi.mock('@apps/api/dashboard/items/create-issue.js', () => made);
const wakes = vi.hoisted(() => ({ wake: vi.fn(async () => true) }));
vi.mock('@domains/chat/lifecycle.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@domains/chat/lifecycle.js')>()), ...wakes }));

const mails = vi.hoisted(() => ({ to: undefined as string | undefined, sendMail: vi.fn(async (_mail: { to: string; subject: string }) => {}) }));
vi.mock('@platform/notify/notifier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/notify/notifier.js')>()),
  mailEnabled: () => true,
  sendMail: mails.sendMail,
}));
vi.mock('@domains/access/team-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team-store.js')>()),
  readMember: async () => (mails.to ? { email: mails.to } : undefined),
}));

const { config } = await import('@platform/config/config.js');
const { scheduleBriefs } = await import('../send.js');
const { scheduleUrgent, forgetLooks } = await import('../urgent/send.js');
const { mailBriefs } = await import('../mail.js');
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

  // What they ask of their brief, from a conversation of the workspace.
  async function adjusts(login: string, conversation: string, input: Record<string, unknown>) {
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: null,
      repo: SHOP,
      item: `workspace:${workspace}`,
      name: 'brief.adjust',
      action: 'brief-adjust',
      input,
      askedBy: login,
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  it('keeps what each one asks of theirs, tells the next brief, and takes it back from the chat or the page', async () => {
    // Arrange
    const conversation = await on(ANA);
    await on(LUIS);

    // Act
    const made = await adjusts(ANA, conversation, { add: ['Sin dependencias', 'Builds: solo si fallan dos veces'], at: '09:00' });
    await db!.updateTable('briefs').set({ last_day: null, at: '08:00' }).execute();
    await scheduleBriefs(db!, WEDNESDAY);
    const told = (await listMessages(db!, conversation, ANA)).messages.at(-1)!.text;
    const his = await call<FollowingView>(LUIS, 'GET', '/following');
    const [first, second] = (made.result as { rules: Array<{ id: string }> }).rules;
    const theirs = await adjusts(LUIS, conversation, { remove: [first!.id] });
    await adjusts(ANA, conversation, { remove: [first!.id] });
    const left = await call<FollowingView>(ANA, 'DELETE', `/rules/${second!.id}`);

    // Assert
    expect(made).toMatchObject({ status: 'done', card: { title: 'Ajustar tu resumen', text: { value: expect.stringContaining('- A las 09:00') } } });
    expect(told).toContain('- Sin dependencias');
    expect(his.body.rules).toEqual([]);
    expect(theirs.status).toBe('refused');
    expect(left.body.rules).toEqual([]);
  });

  it('only says how it is when nothing is asked, without a card', async () => {
    // Arrange
    const conversation = await on(ANA);

    // Act
    const asked = await adjusts(ANA, conversation, {});
    const noMail = await adjusts(ANA, conversation, { mail: true });

    // Assert
    expect(asked).toMatchObject({ status: 'done', card: null, result: { enabled: true, rules: [] } });
    expect(noMail).toMatchObject({ status: 'refused', error: 'No hay un correo adonde mandarlo.' });
  });

  it('lets only an administrator say what is looked at, for everyone', async () => {
    // Arrange
    const conversation = await on(ANA);

    // Act
    const denied = await call(ANA, 'POST', '/sources', { source: 'work', on: false });
    const off = await call<FollowingView>('admin-dev', 'POST', '/sources', { source: 'work', on: false });
    await scheduleBriefs(db!, WEDNESDAY);
    const told = (await listMessages(db!, conversation, ANA)).messages.at(-1)!.text;
    await call('admin-dev', 'POST', '/sources', { source: 'work', on: true });

    // Assert
    expect(denied.status).toBe(403);
    expect(off.body.sources).toMatchObject([
      { id: 'work', on: false },
      { id: 'main', on: true },
    ]);
    expect(told).toContain('no se revisa, aunque las reglas lo nombren: el trabajo detenido');
  });

  describe('something urgent', () => {
    const broken: MainState = {
      branch: 'main',
      state: 'failing',
      since: { sha: 'b8e3781aa', title: 'feat: cupones', at: '2026-12-16T17:30:00Z' },
      last: null,
    };
    const passing: MainState = { branch: 'main', state: 'passing', since: null, last: null };
    const looking = (backoffice: MainState, shop: MainState = passing) => ({
      main: vi.fn(async (repo: string) => (repo === ADMIN ? backoffice : shop)),
      ask: vi.fn(async () => null),
    });
    const at = (time: string) => new Date(`2026-12-16T${time}Z`);
    const urgentOf = async (conversation: string, login: string) =>
      (await listMessages(db!, conversation, login)).messages.filter((m) => m.event?.code === 'urgent');

    beforeEach(async () => {
      forgetLooks();
      await db!.deleteFrom('urgent_signals').execute();
    });

    it('is told once to who sees that repository, only in the hours and to who wants it', async () => {
      // Arrange
      const ana = await on(ANA);
      const luis = await on(LUIS);
      const deps = looking(broken);

      // Act
      const early = await scheduleUrgent(db!, at('13:00:00'), deps);
      const asked = deps.main.mock.calls.length;
      const told = await scheduleUrgent(db!, at('18:00:00'), deps);
      const soon = await scheduleUrgent(db!, at('18:01:00'), deps);
      await db!.updateTable('conversation_messages').set({ status: 'done' }).execute();
      const later = await scheduleUrgent(db!, at('18:10:00'), deps);

      // Assert
      expect([early, asked]).toEqual([[], 0]);
      expect([told, soon, later]).toEqual([[ANA], [], []]);
      expect(deps.main).toHaveBeenCalledTimes(4);
      expect(await urgentOf(ana, ANA)).toMatchObject([{ status: 'queued', text: expect.stringContaining('b8e3781') }].map(({ text }) => ({ text })));
      expect(await urgentOf(luis, LUIS)).toEqual([]);
    });

    it('is another one when it breaks again after passing, and none for who turned it off', async () => {
      // Arrange
      const conversation = await on(ANA);
      await scheduleUrgent(db!, at('18:00:00'), looking(broken));
      await db!.updateTable('conversation_messages').set({ status: 'done' }).execute();

      // Act
      await scheduleUrgent(db!, at('18:10:00'), looking(passing));
      const again = await scheduleUrgent(db!, at('18:20:00'), looking(broken));
      await db!.updateTable('conversation_messages').set({ status: 'done' }).execute();
      await adjusts(ANA, conversation, { urgent: false });
      const off = await scheduleUrgent(db!, at('18:30:00'), looking(broken, broken));

      // Assert
      expect([again, off]).toEqual([[ANA], []]);
      expect(await urgentOf(conversation, ANA)).toHaveLength(2);
    });

    it('does not look at what an administrator switched off, nor repeats what the brief has just read', async () => {
      // Arrange
      await on(ANA);
      await call('admin-dev', 'POST', '/sources', { source: 'main', on: false });
      const deps = looking(broken);

      // Act
      const off = await scheduleUrgent(db!, at('18:00:00'), deps);
      const asked = deps.main.mock.calls.length;
      await call('admin-dev', 'POST', '/sources', { source: 'main', on: true });
      await db!.updateTable('briefs').set({ last_at: new Date().toISOString() }).execute();
      const covered = await scheduleUrgent(db!, at('18:10:00'), deps);

      // Assert
      expect([off, asked, covered]).toEqual([[], 0, []]);
    });
  });

  it('mails each answer once to who wants it, from when they turned it on', async () => {
    // Arrange
    const conversation = await on(ANA);
    const opened = (await getConversation(db!, conversation))!;
    await scheduleBriefs(db!, WEDNESDAY);
    const answer = async (text: string) => {
      const asked = (await listMessages(db!, conversation, ANA)).messages.filter((m) => m.kind === 'person').at(-1)!;
      await addMessage(db!, opened, { kind: 'ronin', sessionLogin: ANA, replyTo: asked.n, text, status: 'done' });
      await db!.updateTable('conversation_messages').set({ status: 'done' }).where('n', '=', asked.n).execute();
    };
    await answer('**El de antes.**');
    mails.to = 'persona@gmail.com';
    await call(ANA, 'PATCH', '/', { mail: true });

    // Act
    await mailBriefs(db!);
    await scheduleBriefs(db!, THURSDAY);
    await answer('**Un punto para hoy**');
    await mailBriefs(db!);
    await mailBriefs(db!);
    mails.to = undefined;

    // Assert
    expect(mails.sendMail.mock.calls.map(([mail]) => mail)).toMatchObject([{ to: 'persona@gmail.com', subject: 'Resumen: Un punto para hoy' }]);
  });
});
