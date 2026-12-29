import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { listFindings, saveFindings, type NewFinding } from '@domains/review/findings/store.js';

// «Publica los hallazgos» (findings.publish), on a real database: one review
// as who asked, without a text, with a comment on each one's line; nothing
// twice, and never with a review of theirs still not sent.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
const HEAD = 'a'.repeat(40);
const FILES = [
  {
    path: 'src/cart.ts',
    status: 'modified',
    additions: 2,
    deletions: 0,
    patch: '@@ -1,2 +1,4 @@\n const total = 0;\n+if (coupon) apply();\n+ship(total);\n return total;',
  },
];
const URL = 'https://example.test/pr/27#review-1';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }): Promise<Access> => ({
    admin: false,
    repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: login !== 'nadie', desplegar: false } }],
  }),
}));

const page = vi.hoisted(() => ({ files: [] as object[], threads: [] as Array<{ comments: Array<{ body: string }> }> }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async () => ({ entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'pr', number: 27 }, detail: { pr: { number: 27 } } }),
  filesContext: async () => ({
    entry: { productRepo: 'northwind/shoppingcart' },
    prNumber: 27,
    files: { headSha: 'a'.repeat(40), files: page.files, threads: page.threads },
  }),
  offeredTo: async () => ({ actions: [], why: () => 'La página no lo ofrece ahora.' }),
}));

type Sent = { verdict: string; body: string; commitSha: string; comments: Array<{ path: string; lines: object; body: string }> };
const host = vi.hoisted(() => ({
  review: vi.fn(async (_ref: unknown, _input: unknown, _as: unknown) => ({ url: 'https://example.test/pr/27#review-1' })),
  pending: null as { threads: Array<{ comments: object[] }> } | null,
}));
vi.mock('@platform/integrations/registry/code-of.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/code-of.js')>()),
  codeOf: async () => ({ change: (n: number) => ({ id: n }), code: { review: host.review, pendingReviews: { pendingReview: async () => host.pending } } }),
  personIdentity: async (login: string) => ({ id: login, login }),
}));

const { takeChatAction } = await import('../actions/take.js');
const { chatActionView } = await import('../actions/view.js');

const COUPON: NewFinding = { path: 'src/cart.ts', from: 2, to: 2, kind: 'risk', title: 'El cupón', text: 'Se usa dos veces.', severity: 'important' };
const SHIPPING: NewFinding = { path: 'src/cart.ts', from: 3, to: 3, kind: 'bug', title: 'El envío', text: 'Sale negativo.', severity: 'critical' };

describe.skipIf(!TEST_DATABASE_URL)('publishing the findings from the chat', () => {
  let drop: () => Promise<void>;
  let n = 0;
  let conversation = '';
  let message = 0;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    vi.clearAllMocks();
    Object.assign(page, { files: FILES, threads: [] });
    host.pending = null;
    await db!.deleteFrom('pr_findings').execute();
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${1000 + ++n}`, kind: 'change', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Publica los hallazgos', status: 'taken' })).n;
  });

  const save = async (...findings: NewFinding[]) =>
    (await saveFindings(db!, { repo: REPO, pr: 27, headSha: HEAD, origin: 'reading', findings, lineText: lineTextIn(FILES as never) })).ids as string[];

  const leave = (input: Record<string, unknown> = {}, by = 'persona') =>
    askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'findings.publish',
      action: 'publish-findings',
      input,
      askedBy: by,
    });

  async function asked(input: Record<string, unknown> = {}, by = 'persona') {
    const row = await leave(input, by);
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const sent = (call = 0) => host.review.mock.calls[call]![1] as Sent;

  it('sends one review without a text, a comment on each line, as who asked, and keeps the card', async () => {
    // Arrange
    const [coupon, shipping] = await save(COUPON, SHIPPING);

    // Act
    const row = await asked();

    // Assert
    expect(host.review).toHaveBeenCalledTimes(1);
    expect(host.review.mock.calls[0]![2]).toMatchObject({ login: 'persona' });
    expect(sent()).toMatchObject({ verdict: 'comment', body: '', commitSha: HEAD });
    expect(sent().comments.map((c) => [c.path, c.lines])).toEqual([
      ['src/cart.ts', { side: 'head', line: 3 }],
      ['src/cart.ts', { side: 'head', line: 2 }],
    ]);
    expect(chatActionView(row, 'persona')).toMatchObject({
      status: 'done',
      title: 'Publicar 2 hallazgos en el pull request #27',
      findings: [
        { id: shipping, kind: 'bug', title: 'El envío', path: 'src/cart.ts', line: 3 },
        { id: coupon, kind: 'risk', title: 'El cupón', path: 'src/cart.ts', line: 2 },
      ],
      outcome: 'Publicado por persona en una sola revisión.',
      url: URL,
    });
    // Still to resolve here.
    expect((await listFindings(db!, REPO, 27)).map((f) => [f.status, f.publishedBy, f.publishedUrl])).toEqual([
      ['open', 'persona', URL],
      ['open', 'persona', URL],
    ]);
  });

  it('publishes only the ones asked for, and next time only what is missing', async () => {
    // Arrange
    const [, shipping] = await save(COUPON, SHIPPING);

    // Act
    const one = await asked({ findings: [shipping] });
    const rest = await asked();
    const none = await asked();

    // Assert
    expect(one.card?.title).toBe('Publicar 1 hallazgo en el pull request #27');
    expect(sent(1).comments).toHaveLength(1);
    expect(rest.result?.said).toBe('Publicado por persona en una sola revisión. El otro ya estaba publicado.');
    expect(none).toMatchObject({ status: 'refused', card: null, error: 'No hay hallazgos nuevos que publicar: los 2 que hay ya están publicados.' });
    expect(host.review).toHaveBeenCalledTimes(2);
  });

  it('publishes them once when asked twice at the same time', async () => {
    // Arrange
    await save(COUPON);
    const rows = await Promise.all([leave(), leave()]);

    // Act
    await Promise.all(rows.map((r) => takeChatAction(r.id)));

    // Assert
    expect(host.review).toHaveBeenCalledTimes(1);
  });

  it('leaves out one whose line changed, and says so on the card', async () => {
    // Arrange
    await save(COUPON, SHIPPING);
    await db!.updateTable('pr_findings').set({ status: 'stale' }).where('title', '=', 'El cupón').execute();

    // Act
    const row = await asked();

    // Assert
    expect(sent().comments).toHaveLength(1);
    expect(row.card?.warnings).toEqual(['1 hallazgo desactualizado no se publica: su línea cambió.']);
  });

  it('sends nothing with a review of theirs still not sent, without the permission or without findings', async () => {
    // Act
    const empty = await asked();
    await save(COUPON);
    const forbidden = await asked({}, 'nadie');
    host.pending = { threads: [{ comments: [{}, {}] }] };
    const unsent = await asked();

    // Assert
    expect(empty).toMatchObject({ status: 'refused', error: 'No hay hallazgos sin resolver.' });
    expect(forbidden).toMatchObject({ status: 'refused', error: expect.stringContaining('permiso') });
    expect(unsent).toMatchObject({ status: 'refused', error: expect.stringContaining('Hay una revisión tuya sin enviar, con 2 comentarios') });
    expect(host.review).not.toHaveBeenCalled();
  });

  it('fails whole on its card, and does not repeat what got there without an answer', async () => {
    // Arrange
    await save(COUPON);
    host.review.mockRejectedValueOnce(new IntegrationError('transient', 'GitHub no respondió'));

    // Act
    const failed = await asked();
    const kept = await listFindings(db!, REPO, 27);
    page.threads = [{ comments: [{ body: (host.review.mock.calls[0]![1] as Sent).comments[0]!.body }] }];
    const again = await asked();

    // Assert
    expect(failed).toMatchObject({ status: 'failed', error: 'GitHub no respondió', card: { title: 'Publicar 1 hallazgo en el pull request #27' } });
    expect(kept[0]!.publishedAt).toBeNull();
    expect(again).toMatchObject({ status: 'refused', error: 'No hay hallazgos nuevos que publicar: el que hay ya está publicado.' });
    expect(host.review).toHaveBeenCalledTimes(1);
  });
});
