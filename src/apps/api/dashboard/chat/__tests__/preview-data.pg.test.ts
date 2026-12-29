import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';

// The data a preview loads, from its conversation (#1586): how it's shown,
// Detener and Volver a intentar. Invented data.

const REPO = 'northwind/shoppingcart';
let db: Db | null = null;
let pr = 60;

const published = vi.hoisted(() => vi.fn());
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/events/bus.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/events/bus.js')>()),
  publishQuietly: (_db: unknown, event: unknown) => published(event),
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
const launchPreviewWorker = vi.hoisted(() => vi.fn());
vi.mock('@domains/previews/preview.js', () => ({ launchPreviewWorker, missingVarsIn: () => [] }));
vi.mock('@apps/api/dashboard/items/github.js', () => ({
  repoGithub: async () => ({ issues: [], prs: [{ number: pr, headRefName: 'arreglo', fork: false }], prIssue: {}, closedBy: {} }),
}));

const { chatRoutes } = await import('../routes.js');
const { conversationOfPreview } = await import('../preview-data.js');
const { talkOf } = await import('../view.js');

const access = (acciones: boolean): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});

const post = (path: string, acts = true) =>
  chatRoutes().request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
    session: { login: 'persona', token: 't' },
    access: access(acts),
  } as never);

const rows = [
  { id: 'a-1', what: 'Un pedido vencido', state: 'done', where: { label: 'Pedidos', path: '/pedidos' } },
  { id: 'a-2', what: 'Un cupón', state: 'failed', why: 'no existe la columna' },
  { id: 'a-3', what: 'El correo', state: 'failed', final: true },
];

describe.skipIf(!TEST_DATABASE_URL)('the data of a preview, in the chat', () => {
  let drop: () => Promise<void>;
  let conversation: Conversation;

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
    pr++;
    conversation = await openConversation(db!, REPO, { kind: 'change', item: `${REPO}#${pr}`, related: [] });
  });

  const load = (status: 'working' | 'done') =>
    addMessage(db!, conversation, {
      kind: 'ronin',
      text: 'La preview está lista, con estos datos:',
      status,
      event: {
        code: 'preview-data',
        data: {
          repo: REPO,
          pr,
          kind: 'start',
          rows,
          at: new Date().toISOString(),
          failed: { 'a-2': { piece: { what: 'Un cupón', sql: 'INSERT SECRETO;' }, error: 'x' } },
        },
      },
    });
  const shown = async () => (await talkOf(db!, conversation, 'persona')).messages.at(-1)!;

  it('shows its rows, never their SQL', async () => {
    // Arrange
    await load('done');

    // Act
    const message = await shown();

    // Assert
    expect(message.data).toEqual(rows);
    expect(JSON.stringify(message)).not.toContain('SECRETO');
  });

  it('stops the data on its way with Detener, when there is no answer to stop', async () => {
    // Arrange
    await load('working');
    published.mockClear();

    // Act
    const res = await post(`/${conversation.id}/stop`);

    // Assert
    expect(res.status).toBe(200);
    expect(published.mock.calls).toEqual([[{ type: 'preview-data-control', target: `${REPO}#${pr}`, what: 'stop' }]]);
  });

  it('stops the answer first', async () => {
    // Arrange
    await load('working');
    await addMessage(db!, conversation, { kind: 'ronin', text: '', status: 'working', sessionLogin: 'persona' });
    published.mockClear();

    // Act
    await post(`/${conversation.id}/stop`);

    // Assert
    expect(published).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'preview-data-control' }));
    expect((await shown()).status).toBe('working');
  });

  it('loads again one that failed, once', async () => {
    // Arrange
    await load('done');

    // Act
    const first = await post(`/${conversation.id}/data/a-2/retry`);
    const second = await post(`/${conversation.id}/data/a-2/retry`);

    // Assert
    expect([first.status, second.status]).toEqual([202, 409]);
    expect(launchPreviewWorker.mock.calls).toEqual([[{ repo: REPO, prNumber: pr, action: 'retry-data', conversation: conversation.id, row: 'a-2' }]]);
    expect(await shown()).toMatchObject({ status: 'working', data: [{ state: 'done' }, { id: 'a-2', state: 'loading' }, { state: 'failed' }] });
  });

  it('refuses one that is in, one that cannot be loaded, and who cannot act', async () => {
    // Arrange
    await load('done');

    // Act
    const done = await post(`/${conversation.id}/data/a-1/retry`);
    const final = await post(`/${conversation.id}/data/a-3/retry`);
    const reader = await post(`/${conversation.id}/data/a-2/retry`, false);

    // Assert
    expect([done.status, final.status, reader.status]).toEqual([409, 409, 403]);
    expect(launchPreviewWorker).not.toHaveBeenCalled();
  });

  it('opens the pull request’s conversation for a preview asked before anybody wrote', async () => {
    // Arrange
    pr += 100;

    // Act
    const first = await conversationOfPreview(db!, { productRepo: REPO } as never, pr);
    const second = await conversationOfPreview(db!, { productRepo: REPO } as never, pr);

    // Assert
    expect(first.conversation).toBeDefined();
    expect(second).toEqual(first);
  });
});
