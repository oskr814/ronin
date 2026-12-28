import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import type { Access } from '@domains/access/types.js';
import { chatActionNews, startChatActions, type ChatActions } from '@domains/chat/actions/session.js';
import { getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { SpecConversation, type SpecAgent } from '@domains/spec/conversation.js';
import { createSession, listMessages, type SpecSession } from '@domains/spec/store.js';
import { fakeOps, newSession } from '@domains/spec/__tests__/conversation-helpers.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';

// Aprobar el spec asked for in the spec's conversation while it goes on
// (#1086), end to end with a fake agent and a real database: the person
// writes in the spec, the agent asks with `ronin-act`, the API holds it
// while that answer goes on, with its card in the issue's conversation, and
// approves it in that person's name once it ends.

const REPO = 'northwind/shoppingcart';
const ISSUE = `${REPO}#12`;
const HEAD = 'b'.repeat(40);
const ANA = 'persona';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));

// The pages of issue #12 and its spec's PR #27: what each offers, and who has the permission.
const page = vi.hoisted(() => ({ offers: new Set<string>(), acting: new Set<string>() }));
const accessOf = vi.hoisted(() => (login: string): Access => ({
  admin: false,
  repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: page.acting.has(login), desplegar: false } }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const entry = { productRepo: 'northwind/shoppingcart' };
  const LABELS: Record<string, string> = { 'approve-spec': 'Aprobar el spec' };
  const refOf = (id: string) =>
    id === 'northwind/shoppingcart#12'
      ? { kind: 'issue', number: 12, pr: 27 }
      : id === 'northwind/shoppingcart#27'
        ? { kind: 'pr', number: 27, issue: 12 }
        : null;
  // Aprobar el spec is the PR's.
  const listed = (ref: { kind: string }, login: string): ActionView[] =>
    [...page.offers]
      .filter(() => page.acting.has(login) && ref.kind === 'pr')
      .map((id) => ({ id, label: LABELS[id], help: `Ayuda de ${id}.`, place: 'head', confirm: true, command: id }) as unknown as ActionView);
  const context = (id: string) => {
    const ref = refOf(id);

    return ref ? { entry, ref, gh: undefined, detail: { pr: { number: 27, title: 'Cupones', body: 'La primera parte', comments: [] } } } : null;
  };

  return {
    itemRef: async (_: Access, id: string) => (refOf(id) ? { entry, ref: refOf(id), gh: undefined } : null),
    itemContext: async (_: Access, id: string) => context(id),
    actionsOf: async (ctx: { ref: { kind: string } }, who: { login: string }) => listed(ctx.ref, who.login),
    offeredTo: async (ctx: { ref: { kind: string } }, who: { login: string }) => ({
      actions: listed(ctx.ref, who.login),
      why: () => 'La página no lo ofrece ahora.',
    }),
    filesContext: async (_: Access, id: string) => (refOf(id) ? { entry, prNumber: 27, files: { headSha: HEAD, threads: [] } } : null),
  };
});
const acts = vi.hoisted(() => ({
  decideFor: vi.fn(async () => ({ url: 'https://example.test/pr/27' })),
  filesActionFor: vi.fn(async () => ({ ok: true })),
  itemActionFor: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
// What Aprobar el spec does in ronin (#1141), as its button: here, who approved.
const approving = vi.hoisted(() => ({
  localSpecOfItem: vi.fn(async (): Promise<object | null> => null),
  approveSpec: vi.fn(async () => {}),
}));
vi.mock('@apps/api/dashboard/spec/approve.js', () => approving);
// The spec's process isn't started: the test drives its conversation.
vi.mock('@domains/spec/lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/spec/lifecycle.js')>()),
  wake: vi.fn(async () => {}),
}));

const { takeChatAction } = await import('../actions/take.js');
const { releaseHeld } = await import('../actions/held.js');
const { ANSWER_FAILED, SAID_MORE } = await import('../actions/approve-spec.js');
const { startChatActionListener } = await import('../actions/listener.js');
const { chatActionView } = await import('../actions/view.js');
const { chatRoutes } = await import('../routes.js');
const { specRoutes } = await import('@apps/api/dashboard/spec.js');

// An agent whose answers run what the test says: asking with ronin-act.
class ActingAgent implements SpecAgent {
  busy = false;
  sessionId: string | null = 'agent-session-1';
  asked: string[] = [];
  constructor(private readonly answers: Array<() => Promise<void>>) {}

  async ask(text: string): Promise<TurnResult> {
    this.asked.push(text);
    await this.answers.shift()?.();

    return { ok: true, reply: 'Listo.\n<!-- ronin:turn {"suggestions": [], "changed": []} -->', durationMs: 1, interrupted: false };
  }
}

describe.skipIf(!TEST_DATABASE_URL)('Aprobar el spec from the spec’s conversation (#1086)', () => {
  let drop: () => Promise<void>;
  let acting: ChatActions | null = null;
  let session: SpecSession;
  const told: { current: SpecConversation | null } = { current: null };

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    // One that a test left held would be approved in the next one, whose listener looks at all of them.
    await db!.deleteFrom('chat_actions').execute();
    page.offers = new Set(['approve-spec']);
    page.acting = new Set([ANA, 'otra']);
    session = await createSession(db!, newSession({ item: ISSUE, issue: String(Date.now()), issueNumber: 12, issueKey: ISSUE }));
    approving.localSpecOfItem.mockResolvedValue({ ...session, files: [{ path: 'spec.md' }] });
    acting = await startChatActions({
      repo: REPO,
      label: 'spec',
      db: db!,
      wait: { takeMs: 3_000, pollMs: 20 },
      fromRun: () => true,
      onDone: (step) => told.current?.step(step),
    });
    acting.server.bind(process.pid);
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  // What ronin-act sends.
  async function act(name: string, input: object = {}): Promise<Record<string, unknown>> {
    const res = await fetch(`${acting!.server.url}/actions/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${acting!.server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });

    return (await res.json()) as Record<string, unknown>;
  }

  // The API's listener: what's asking, taken.
  async function takes(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const row = await db!.selectFrom('chat_actions').select('id').where('spec_session_id', '=', session.id).where('status', '=', 'asking').executeTakeFirst();
      if (row) {
        await takeChatAction(row.id);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // ronin asks in its answer, as the API takes it; what it heard.
  const asking = (name: string, heard: Array<Record<string, unknown>>) => async () => {
    const [answer] = await Promise.all([act(name), takes()]);
    heard.push(answer);
  };

  // What the person writes in the spec, as the page sends it.
  async function write(text: string, login = ANA) {
    const res = await specRoutes().request(
      `/${session.id}/messages`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) },
      {
        session: { login, token: 't' },
        access: accessOf(login),
      } as never,
    );

    return res.status;
  }

  async function click(id: string, what: 'confirm' | 'cancel', login = ANA) {
    const res = await chatRoutes().request(`/actions/${id}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login, token: 't' },
      access: accessOf(login),
    } as never);

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  const conversationOf = (agent: SpecAgent) =>
    new SpecConversation({
      db: db!,
      session,
      agent,
      ops: fakeOps(new Set()),
      intro: async () => 'INTRO',
      quotaWait: async () => null,
      actions: {
        asking: acting!.asking,
        news: (conversation, since) => chatActionNews(db!, conversation, since, { spec: session.id, heard: acting!.heard }),
      },
    });

  const cardsOf = async (): Promise<ChatAction[]> => {
    const rows = await db!.selectFrom('chat_actions').select('id').where('spec_session_id', '=', session.id).orderBy('created_at').execute();

    return Promise.all(rows.map(async (r) => (await getChatAction(db!, r.id))!));
  };

  it('refuses it when who wrote has no permission any more, and leaves no card', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', heard)]));
    await write('Apruébalo');
    page.acting.delete(ANA);

    // Act
    await conversation.turn();

    // Assert
    expect(heard).toEqual([{ error: expect.stringMatching(/^No tienes permiso/) }]);
    expect((await cardsOf()).map((c) => c.status)).toEqual(['refused']);
    expect(approving.approveSpec).not.toHaveBeenCalled();
  });

  it('can’t ask for what the page doesn’t offer who wrote, and who has no permission can’t write', async () => {
    // Arrange
    page.offers = new Set();
    approving.localSpecOfItem.mockResolvedValue({ ...session, files: [] });
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', heard)]));
    await write('Apruébalo');
    page.acting.delete('otra');

    // Act
    await conversation.turn();
    const refused = await write('Y apruébalo tú', 'otra');

    // Assert
    expect(heard).toEqual([{ error: 'esta corrida no puede usar "spec.approve"' }]);
    expect(await cardsOf()).toEqual([]);
    expect(refused).toBe(403);
  });

  it('holds it while the answer that asked goes on, and approves it as who wrote once it ends', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const during: Array<{ approved: number; outcome: string | undefined }> = [];
    const conversation = conversationOf(
      new ActingAgent([
        async () => {
          await asking('spec.approve', heard)();
          await releaseHeld(REPO);
          during.push({ approved: approving.approveSpec.mock.calls.length, outcome: chatActionView((await cardsOf())[0]!, ANA).outcome });
        },
      ]),
    );
    await write('Apruébalo');

    // Act
    await conversation.turn();
    await Promise.all([releaseHeld(REPO), releaseHeld(REPO)]);

    // Assert
    const [card] = await cardsOf();
    expect(heard[0]).toMatchObject({ status: 'held', done: false, message: expect.stringContaining('cuando termines') });
    expect(during).toEqual([{ approved: 0, outcome: 'Se aprueba cuando termine la respuesta.' }]);
    expect(card).toMatchObject({ status: 'done', decidedBy: ANA, card: { title: expect.stringMatching(/^Aprobar el spec del issue/) } });
    expect(approving.approveSpec).toHaveBeenCalledOnce();
    expect(approving.approveSpec).toHaveBeenCalledWith(db, expect.objectContaining({ login: ANA }), expect.objectContaining({ id: session.id }));
  });

  it('is offered to what is written while ronin answers, when the page has no button', async () => {
    // Arrange
    page.offers = new Set();
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', heard)]));
    await write('Apruébalo');

    // Act
    await conversation.turn();

    // Assert
    expect(heard[0]).toMatchObject({ status: 'held' });
  });

  it('is approved on the notice of its spec', async () => {
    // Arrange
    const heard: Array<(event: Record<string, unknown>) => void> = [];
    const hub = { subscribe: (fn: (event: Record<string, unknown>) => void) => (heard.push(fn), () => {}) };
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', [])]));
    const stop = await startChatActionListener(hub as never);
    await write('Apruébalo');
    await conversation.turn();
    const before = (await cardsOf())[0]!.status;

    // Act
    for (const fn of heard) fn({ type: 'spec', repo: REPO, session: session.id });

    // Assert
    expect(before).toBe('held');
    await vi.waitFor(async () => expect((await cardsOf())[0]!.status).toBe('done'));
    expect(approving.approveSpec).toHaveBeenCalledOnce();
    stop();
  });

  it('isn’t approved when something else was written before the answer ended', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(
      new ActingAgent([
        async () => {
          await asking('spec.approve', heard)();
          await write('Espera, falta el redondeo');
        },
        async () => {},
      ]),
    );
    await write('Apruébalo');

    // Act
    await conversation.turn();
    await releaseHeld(REPO);
    const waiting = (await cardsOf())[0]!.status;
    await conversation.turn();
    await releaseHeld(REPO);

    // Assert
    expect(waiting).toBe('held');
    expect((await cardsOf())[0]).toMatchObject({ status: 'stale', error: SAID_MORE });
    expect(approving.approveSpec).not.toHaveBeenCalled();
  });

  it('isn’t approved when the answer that asked for it failed', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(
      new ActingAgent([
        async () => {
          await asking('spec.approve', heard)();
          throw new Error('se cortó');
        },
      ]),
    );
    await write('Apruébalo');

    // Act
    await conversation.turn();
    await releaseHeld(REPO);

    // Assert
    expect((await cardsOf())[0]).toMatchObject({ status: 'stale', error: ANSWER_FAILED });
    expect(approving.approveSpec).not.toHaveBeenCalled();
  });

  it('reads another issue with what who wrote sees, as a step of its answer and with no card', async () => {
    // Arrange
    page.offers = new Set();
    const heard: Array<Record<string, unknown>> = [];
    const agent = new ActingAgent([
      async () => {
        heard.push((await Promise.all([act('read.item', { item: '#27' }), takes()]))[0]);
        heard.push((await Promise.all([act('read.item', { item: 'contoso/contoso#1' }), takes()]))[0]);
      },
    ]);
    const conversation = conversationOf(agent);
    told.current = conversation;
    await write('Mira el #27, que ya hizo una parte');

    // Act
    await conversation.turn();

    // Assert
    const answer = (await listMessages(db!, session.id)).at(-1);
    expect(heard[0]).toMatchObject({ status: 'done', item: `${REPO}#27`, pr: { title: 'Cupones' } });
    expect(heard[1]).toEqual({ error: expect.stringMatching(/no existe, o quien te escribió no lo ve/) });
    expect((await cardsOf()).map((c) => [c.name, c.status, c.card])).toEqual([
      ['read.item', 'done', null],
      ['read.item', 'refused', null],
    ]);
    expect(JSON.stringify(answer?.steps)).toContain('Leyó otro issue o pull request');
  });

  it('never confirms a card itself, and nobody but who asked does from the page', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(
      new ActingAgent([
        async () => {
          await asking('spec.approve', heard)();
          heard.push(await act('chat.confirm'));
        },
      ]),
    );
    await write('Apruébalo');

    // Act
    await conversation.turn();
    await releaseHeld(REPO);
    const [card] = await cardsOf();
    const byOther = await click(card!.id, 'confirm', 'otra');

    // Assert
    expect(heard[0]).toMatchObject({ status: 'held' });
    expect(heard[1]).toEqual({ error: expect.any(String) });
    expect(byOther.status).toBe(403);
    expect((await getChatAction(db!, card!.id))?.status).toBe('done');
    expect(approving.approveSpec).toHaveBeenCalledOnce();
  });
});
