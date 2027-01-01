import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { addMessage, openConversation } from '../store.js';
import { getChatAction, leaveCard, moveChatAction, type ChatAction } from '../actions/store.js';
import type { RunServices } from '@platform/actions/executors.js';
import { chatActionNews, startChatActions, WAITING, type ChatActions } from '../actions/session.js';

const tool = vi.hoisted(() => vi.fn(async () => ({ raw: '{"items":[]}' })));
vi.mock('../actions/github.js', async (original) => ({ ...(await original<object>()), readToolAs: tool }));

// What a session of the chat gets when it asks for an action (#1081), with
// the API played by the test: a card isn't done, a refusal says why, and
// the next turn hears how the cards ended.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
const CLOSE = { method: 'POST', path: '/api/items/#27/decision', body: { decision: 'close', text: 'Otro enfoque' } };

describe.skipIf(!TEST_DATABASE_URL)("a session's actions", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let actions: ChatActions | null = null;
  let conversation = '';
  let n = 0;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterEach(async () => {
    await actions?.server.close();
    actions = null;
  });

  afterAll(async () => {
    await drop();
  });

  async function started(offered: string[], onDone?: (step: string) => void, more: { services?: RunServices; change?: boolean } = {}): Promise<ChatActions> {
    n++;
    const opened = await openConversation(db, REPO, { item: `${REPO}#${n}`, kind: 'change', related: [] });
    conversation = opened.id;
    const messageN = (await addMessage(db, opened, { kind: 'person', author: 'persona', text: 'Ciérralo', status: 'taken' })).n;
    actions = await startChatActions({
      conversation,
      repo: REPO,
      label: 'chat',
      db,
      wait: { takeMs: 2_000, pollMs: 20 },
      fromRun: () => true,
      ...(onDone ? { onDone } : {}),
      ...(more.services ? { services: more.services } : {}),
    });
    actions.server.bind(process.pid);
    actions.asking({ messageN, by: 'persona', offered: offered.map((action) => ({ action, item: ITEM })), ...(more.change ? { change: true } : {}) });

    return actions;
  }

  // The agent's call, as ronin-act makes it.
  async function act(s: ChatActions, name: string, input: object = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${s.server.url}/actions/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${s.server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  // The API, which takes it as soon as it's there.
  async function api(answer: (row: ChatAction) => Promise<unknown>): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const row = await db
        .selectFrom('chat_actions')
        .select('id')
        .where('conversation_id', '=', conversation)
        .where('status', '=', 'asking')
        .executeTakeFirst();
      if (row) {
        await answer((await getChatAction(db, row.id))!);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it('hears that a card waits, and that it is not done', async () => {
    // Arrange
    const s = await started(['close-pr', 'ronin']);
    const card = { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] };

    // Act
    const [answer] = await Promise.all([act(s, 'ronin', CLOSE), api((row) => leaveCard(db, row.id, card, null))]);

    // Assert
    expect(answer).toEqual({ status: 200, body: { ok: true, status: 'waiting', done: false, message: WAITING } });
    const row = await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ name: 'ronin', action: 'close-pr', asked_by: 'persona', item: ITEM, input: { reason: 'Otro enfoque', item: '#27' } });
  });

  it('tells the answer a step when one it does at once got done, and nothing for a card', async () => {
    // Arrange
    const steps: string[] = [];
    const s = await started(['resolve-thread', 'close-pr', 'ronin'], (step) => steps.push(step));

    // Act
    await Promise.all([
      act(s, 'ronin', { method: 'POST', path: '/api/items/#27/files/actions', body: { action: 'resolve', threadId: 'T_1' } }),
      api((row) => moveChatAction(db, row.id, ['asking'], 'done', { result: {} })),
    ]);
    await Promise.all([act(s, 'ronin', CLOSE), api((row) => leaveCard(db, row.id, { title: 'Cerrar', button: 'Cerrar', notes: [] }, null))]);

    // Assert
    expect(steps).toEqual(['Resolvió una conversación del código']);
  });

  it('leaves for the API a write of GitHub, says it as a step, and does none of a flow (#1652)', async () => {
    // Arrange
    const steps: string[] = [];
    const s = await started(['ronin'], (step) => steps.push(step));
    const label = { method: 'POST', path: `/repos/${REPO}/issues/27/labels`, body: { labels: ['bug'] } };

    // Act
    const [labeled] = await Promise.all([act(s, 'github', label), api((row) => moveChatAction(db, row.id, ['asking'], 'done', { result: {} }))]);
    const merged = await act(s, 'github', { method: 'POST', path: `/repos/${REPO}/pulls/27/merge` });

    // Assert
    const rows = await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation).execute();
    expect(labeled.body).toMatchObject({ done: true });
    expect(rows).toMatchObject([{ name: 'github', action: 'github-write', asked_by: 'persona', input: label }]);
    expect(steps).toEqual(['Agregó etiquetas a #27']);
    expect(merged.body.error).toContain('pr.merge');
  });

  it("reads a repository's tool as who wrote, without leaving a card (#1670)", async () => {
    // Arrange
    const steps: string[] = [];
    const s = await started(['ronin'], (step) => steps.push(step));
    const asked = { tool: 'sentry', path: '/issues' };

    // Act
    const read = await act(s, 'tool', asked);

    // Assert
    expect(read.body).toMatchObject({ raw: '{"items":[]}' });
    expect(tool).toHaveBeenCalledWith('persona', asked, REPO, ITEM);
    expect(steps).toEqual(['Consultó sentry']);
    expect(await db.selectFrom('chat_actions').select('id').where('conversation_id', '=', conversation).execute()).toEqual([]);
  });

  it('asks on an item it names whatever its page offers, and leaves for the API to say why its own cannot (#1667)', async () => {
    // Arrange
    const s = await started(['ronin']);
    const taken = () => api((row) => moveChatAction(db, row.id, ['asking'], 'done', { result: {} }));

    // Act
    await Promise.all([act(s, 'pr.approve', { item: '#31' }), taken()]);
    await Promise.all([act(s, 'pr.merge'), taken()]);

    // Assert
    const rows = await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation).orderBy('created_at').execute();
    expect(rows).toMatchObject([
      { action: 'approve', item: ITEM, input: { item: '#31' } },
      { action: 'merge', item: ITEM, input: {} },
    ]);
  });

  it('asks in the workspace’s chat which one, when it names none (#1667)', async () => {
    // Arrange
    const s = await started(['ronin']);
    s.asking({ messageN: 1, by: 'persona', offered: [{ action: 'ronin', item: 'workspace:1' }] });

    // Act
    const unnamed = await act(s, 'pr.approve');

    // Assert
    expect(unnamed.body.error).toContain('di en `item` cuál es');
  });

  it('delegates from a person’s request only by deciding it', async () => {
    // Arrange
    const s = await started(['ronin']);
    const offered = [
      { action: 'ronin', item: 'P-12' },
      { action: 'request-decide', item: 'P-12' },
    ];
    s.asking({ messageN: 1, by: 'persona', offered });

    // Act
    const delegated = await act(s, 'work.delegate', { item: '#31' });

    // Assert
    expect(delegated.body.error).toContain('no puede usar');
  });

  it("writes nothing from a spec's own chat (#1652)", async () => {
    // Arrange
    const s = await started(['ronin']);
    s.asking({ messageN: 1, by: 'persona', offered: [{ action: 'ronin', item: ITEM }], conversation, spec: { session: 's1', n: 1, asked: 1 } });

    // Act
    const closed = await act(s, 'ronin', CLOSE);

    // Assert
    expect(closed.body.error).toContain('no se escribe');
  });

  it('hears why the API refused it', async () => {
    // Arrange
    const s = await started(['approve']);

    // Act
    const [answer] = await Promise.all([
      act(s, 'pr.approve'),
      api((row) => moveChatAction(db, row.id, ['asking'], 'refused', { error: 'No puedes aprobar tu propio pull request.' })),
    ]);

    // Assert
    expect(answer).toEqual({ status: 400, body: { error: 'No puedes aprobar tu propio pull request.' } });
  });

  it('can’t ask for what the page doesn’t offer who wrote the message, nor name the PR', async () => {
    // Arrange
    const s = await started(['approve']);

    // Act
    const merge = await act(s, 'pr.merge');
    const named = await act(s, 'pr.approve', { pr: 28 });

    // Assert
    expect(merge.status).toBe(400);
    expect(named.status).toBe(400);
    expect(await db.selectFrom('chat_actions').select('id').where('conversation_id', '=', conversation).execute()).toEqual([]);
  });

  it('hears on its next turn how the cards ended since its last one', async () => {
    // Arrange
    const s = await started(['close-pr', 'approve', 'ronin']);
    const since = new Date(Date.now() - 1000).toISOString();
    const card = (title: string) => ({ title, button: 'x', notes: [] });
    await Promise.all([act(s, 'ronin', CLOSE), api((row) => leaveCard(db, row.id, card('Cerrar el pull request #27'), null))]);
    await Promise.all([act(s, 'pr.approve'), api((row) => leaveCard(db, row.id, card('Aprobar el pull request #27'), 'abc'))]);
    const [close, approve] = await db.selectFrom('chat_actions').select('id').where('conversation_id', '=', conversation).orderBy('created_at').execute();
    await moveChatAction(db, close.id, ['pending'], 'cancelled', { decidedBy: 'persona' });
    await moveChatAction(db, approve.id, ['pending'], 'done', { decidedBy: 'otra', result: { from: 'page' } });

    // Act
    const news = await chatActionNews(db, conversation, since);

    // Assert
    expect(news).toEqual([
      'La tarjeta «Cerrar el pull request #27» se canceló: no se hizo.',
      'La tarjeta «Aprobar el pull request #27» se hizo desde la página, por otra.',
    ]);
  });

  describe('the services of its tests (#1190)', () => {
    const fake = (): RunServices & { ups: string[][] } => {
      const ups: string[][] = [];

      return {
        ups,
        up: async (names) => {
          ups.push(names);

          return { db: { '5432': 20001 } };
        },
        run: async () => ({ exitCode: 0, output: 'ok' }),
        close: async () => {},
      };
    };

    it('brings them up in a turn in Cambiar, with the ports they got', async () => {
      // Arrange
      const services = fake();
      const s = await started([], undefined, { services, change: true });

      // Act
      const up = await act(s, 'services.up', { services: ['db'] });
      const run = await act(s, 'services.run', { service: 'db', command: 'pytest' });

      // Assert
      expect(up).toMatchObject({ status: 200, body: { ports: { db: { '5432': 20001 } } } });
      expect(run).toMatchObject({ status: 200, body: { exitCode: 0, output: 'ok' } });
      expect(services.ups).toEqual([['db']]);
    });

    it('can’t bring them up in a turn in Preguntar', async () => {
      // Arrange
      const services = fake();
      const s = await started([], undefined, { services });

      // Act
      const up = await act(s, 'services.up', { services: ['db'] });

      // Assert
      expect(up.status).not.toBe(200);
      expect(services.ups).toEqual([]);
    });
  });
});
