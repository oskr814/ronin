import { Hono } from 'hono';
import type { DashboardEnv } from '@domains/access/types.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { CHAT_ACTION_OF, isChatAction } from '@platform/actions/catalog/chat.js';
import { WRITE_CARDS } from '@platform/actions/catalog/chat/dashboard-writes.js';
import { ITEM_ACT_IDS } from '@platform/actions/catalog/chat/item-act.js';
import { askedAs, type Asked } from './asked.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, leaveCard, moveChatAction, type ChatAction, type ChatActionCard } from '@domains/chat/actions/store.js';
import { createCommand, finishCommand } from '@platform/commands/store.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';

// What the API does with what a session of the chat asks for (#1081), on a
// real database: what the page doesn't offer is refused, and the rest is done
// at once as who asked (#1334); what has a card keeps it as the record of what
// went out in their name. A card left pending before that still waits for them,
// checked again on the click.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
const HEAD = 'a'.repeat(40);
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));

// The page as each test leaves it: what it offers, its head, its threads, and who has the permission.
const page = vi.hoisted(() => ({
  actions: [] as object[],
  why: 'La página no lo ofrece ahora.',
  head: '',
  threads: [] as Array<{ id: string; isResolved: boolean }>,
  files: [] as object[],
  acting: new Set<string>(),
  // The preview of its PR, as the page reads it: null without one.
  preview: null as 'up' | 'paused' | null,
}));
const accessOf = vi.hoisted(() => (login: string, acciones?: boolean): Access => ({
  admin: false,
  repos: [
    { repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: acciones ?? page.acting.has(login), desplegar: false } },
  ],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const entry = { productRepo: 'northwind/shoppingcart' };
  const mine = (id: string) => id === 'northwind/shoppingcart#27';

  return {
    itemRef: async (_: Access, id: string) => (mine(id) ? { entry, ref: { kind: 'pr', number: 27, issue: 12 } } : null),
    itemContext: async (_: Access, id: string) =>
      mine(id)
        ? {
            entry,
            ref: { kind: 'pr', number: 27, issue: 12 },
            gh: {
              previews: page.preview
                ? [
                    {
                      prNumber: 27,
                      appName: 'web',
                      url: 'https://previews.example.com:20001',
                      sha: 'b8e3781',
                      startedAt: '2026-12-21T10:00:00.000Z',
                      ...(page.preview === 'paused' ? { paused: { at: '2026-12-21T12:00:00.000Z', by: 'ttl' } } : {}),
                    },
                  ]
                : [],
            },
            detail: {
              pr: { number: 27, body: '' },
              ...(page.preview ? { preview: { prNumber: 27, ...(page.preview === 'paused' ? { paused: true } : {}) } } : {}),
            },
          }
        : null,
    filesContext: async (_: Access, id: string) =>
      mine(id) ? { entry, prNumber: 27, files: { headSha: page.head, threads: page.threads, files: page.files } } : null,
    offeredTo: async () => ({ actions: page.actions, why: () => page.why }),
  };
});
const acts = vi.hoisted(() => ({
  decideFor: vi.fn(async () => ({ url: 'https://example.test/pr/27' })),
  filesActionFor: vi.fn(async () => ({ ok: true })),
  itemActionFor: vi.fn(async () => ({ ok: true })),
  commentFor: vi.fn(async () => ({ url: 'https://example.test/pr/27#comment-1' })),
  commentOn: vi.fn((on: unknown) => (on === 'issue' ? 'issue' : 'pr')),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
const edits = vi.hoisted(() => ({ editFor: vi.fn(async () => ({ url: 'https://example.test/pr/27' })) }));
vi.mock('@apps/api/dashboard/items/service/edit.js', () => edits);
vi.mock('../actions/mentions.js', () => ({ unreachedBy: async (_: string, text: string) => (text.includes('@persona-de-fuera') ? ['No le llega.'] : []) }));
// Asking the PR's companion to analyze it (#1149): what the chat passes, and whether one was already being made.
const analysis = vi.hoisted(() => ({ askAnalysis: vi.fn(async () => ({ existing: false, row: {} })) }));
vi.mock('@apps/api/dashboard/items/service/analysis.js', () => analysis);

const { takeChatAction } = await import('../actions/take.js');
const { serveReads } = await import('../actions/dashboard-api.js');
const { readsRoutes } = await import('@apps/api/dashboard/reads.js');

// The reads as the API serves them (#1652): `ronin-act ronin GET /api/read/…`.
serveReads(new Hono<DashboardEnv>().route('/api/read', readsRoutes()));
const brought = (row: { result: Record<string, unknown> | null }) => JSON.parse(String(row.result?.raw)) as Record<string, any>;
const { chatRoutes } = await import('../routes.js');
const { chatActionView } = await import('../actions/view.js');
const { ORPHAN, startChatActionListener } = await import('../actions/listener.js');

const LABELS: Record<string, string> = {
  approve: 'Aprobar',
  'approve-spec': 'Aprobar el spec',
  'request-changes': 'Pedir cambios',
  merge: 'Mergear',
  'close-pr': 'Cerrar',
  'resolve-thread': 'Resolver conversación',
  preview: 'Levantar una preview',
  'preview-stop': 'Bajar la preview',
  assign: 'Delegar',
  comment: 'Comentar',
  'to-draft': 'Volver a borrador',
  'edit-pr': 'Cambiar el título o la descripción',
};
const listed = (id: string, over: Partial<ActionView> = {}) => ({
  id,
  label: LABELS[id],
  place: 'head',
  confirm: true,
  command: id,
  help: `Ayuda de ${id}.`,
  ...over,
});

// spec.approve needs a spec in conversation, which this page (a PR) has not: spec-acts.pg.test.ts.
const CARDS: Array<[Asked, Record<string, unknown>]> = [
  ['pr.approve', {}],
  ['request-changes', { body: 'Falta el caso de un carrito vacío' }],
  ['pr.merge', {}],
  ['close-pr', { reason: 'Se resuelve con otro enfoque' }],
  ['work.delegate', { text: 'Empieza por el cupón' }],
];
const ON_COMMIT = new Set(['approve', 'request-changes', 'merge']);

describe.skipIf(!TEST_DATABASE_URL)("the chat's actions, taken by the API", () => {
  let drop: () => Promise<void>;
  let n = 0;
  let conversation = '';
  let message = 0;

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
    Object.assign(page, { actions: [], head: HEAD, threads: [], acting: new Set(['persona', 'otra']), preview: null });
    await db!.deleteFrom('commands').execute();
    n++;
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${1000 + n}`, kind: 'change', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Hazlo', status: 'taken' })).n;
  });

  // What the session leaves, taken as the API takes it.
  async function asked(what: Asked, input: Record<string, unknown> = {}, by = 'persona'): Promise<ChatAction> {
    const { name, action } = askedAs(what);
    const row = await askChatAction(db!, { conversationId: conversation, messageN: message, repo: REPO, item: ITEM, name, action, input, askedBy: by });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const offer = (...ids: string[]) => (page.actions = ids.map((id) => listed(id)));

  // A card left pending before the chat did things at once (#1334): it still waits for who asked.
  async function leftPending(what: Asked, card: ChatActionCard, headSha: string | null = null, input: Record<string, unknown> = {}): Promise<ChatAction> {
    const { name, action } = askedAs(what);
    const row = await askChatAction(db!, { conversationId: conversation, messageN: message, repo: REPO, item: ITEM, name, action, input, askedBy: 'persona' });

    return (await leaveCard(db!, row.id, card, headSha))!;
  }

  // What the acts were asked, as whom: commentOn only says where a comment goes.
  const done = () => Object.entries(acts).flatMap(([name, fn]): unknown[][] => (name === 'commentOn' ? [] : fn.mock.calls));

  async function click(id: string, what: 'confirm' | 'cancel' | 'retry', login = 'persona', access: Access = accessOf(login)) {
    const res = await chatRoutes().request(`/actions/${id}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login, token: 't' },
      access,
    } as never);

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it.each(CARDS)('does %s at once as who asked, and leaves its card with the page’s button', async (name, input) => {
    // Arrange
    const { action } = askedAs(name);
    offer(action);

    // Act
    const row = await asked(name, input);

    // Assert
    expect(row).toMatchObject({ status: 'done', decidedBy: 'persona', headSha: ON_COMMIT.has(action) ? HEAD : null });
    expect(row.card).toMatchObject({ button: LABELS[action], notes: expect.arrayContaining([`Ayuda de ${action}.`]) });
    expect(done()).toEqual([[expect.objectContaining({ session: { login: 'persona', token: '' } }), ITEM, expect.anything(), undefined]]);
  });

  it('says on the card, in the words of the integration, what goes out in the person’s name and that the issue stays open', async () => {
    // Arrange
    offer('close-pr');

    // Act
    const row = await asked('close-pr', { reason: 'Se resuelve con otro enfoque' });

    // Assert
    expect(row.card).toEqual({
      title: 'Cerrar el pull request #27',
      button: 'Cerrar',
      text: { label: 'Motivo', value: 'Se resuelve con otro enfoque' },
      notes: ['Ayuda de close-pr.', 'El issue #12 sigue abierto.'],
    });
  });

  it('goes back to a draft and changes its text, with the whole of it on the card and whom it does not reach (#1198)', async () => {
    // Arrange
    offer('to-draft', 'edit-pr');

    // Act
    const draft = await asked('to-draft');
    const edited = await asked('edit-pr', { title: 'Aplicar el cupón', body: 'Con @persona-de-fuera' });

    // Assert
    expect(draft).toMatchObject({ status: 'done', card: { title: 'Volver a borrador el pull request #27' } });
    expect(acts.decideFor).toHaveBeenCalledWith(expect.anything(), ITEM, { decision: 'draft' }, undefined);
    expect(edited).toMatchObject({
      status: 'done',
      card: {
        title: 'Cambiar el título y la descripción del pull request #27',
        text: { label: 'Título y descripción nuevos', value: 'Aplicar el cupón\n\nCon @persona-de-fuera' },
        warnings: ['No le llega.'],
      },
    });
    expect(edits.editFor).toHaveBeenCalledWith(expect.anything(), ITEM, 'pr', { title: 'Aplicar el cupón', body: 'Con @persona-de-fuera' });
  });

  // Nuevo issue isn't in the item's list but the «+» of its repo: workspace.pg.test.ts (#1086). The reads are no button: reads.pg.test.ts (#959).
  // Nor the parts of a plan (#1241): plan-change.pg.test.ts. Nor is analyzing a PR or marking its code (#1149): below. Nor publishing its findings: publish-findings.pg.test.ts. Nor its preview's variables: preview-vars.pg.test.ts (#1162). Nor connecting a tool: tool-connect.pg.test.ts (#1670). Nor a change for another part: thread.pg.test.ts (#1209), or another pull request: below (#1667). Nor undoing the last change: undo.test.ts (#1146). Nor deciding a person's request (#1467): requests.pg.test.ts.
  it.each(
    [...Object.keys(CHAT_ACTION_OF), ...ITEM_ACT_IDS, ...Object.keys(WRITE_CARDS)].filter(
      (name) =>
        // Asking someone for a review (#1146): ask-review.test.ts.
        name !== 'ask-review' &&
        // Aprobar el spec doesn't look at the page's list: spec-acts.pg.test.ts.
        name !== 'spec.approve' &&
        (!isChatAction(name) || CHAT_ACTION_OF[name] !== null) &&
        !/^(plan\.|read\.plan|request\.|tool\.|brief\.|tasks\.)/.test(name) &&
        // Only in a brief (#961), or about the person's own: brief.pg.test.ts and tasks.pg.test.ts.
        !['issues.propose', 'issues.create', 'pr.analyze', 'pr.mark', 'findings.publish', 'preview.vars', 'part.change', 'pr.change', 'undo-change'].includes(
          name,
        ),
    ) as Asked[],
  )('refuses %s with the reason when the page doesn’t offer it', async (name) => {
    // Act: the page offers nothing (beforeEach).
    const row = await asked(name, name === 'resolve-thread' ? { thread: 'T1' } : {});

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'La página no lo ofrece ahora.', card: null });
    expect(Object.values(acts).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  describe('another person’s pull request (#1667)', () => {
    const theirs = (...ids: string[]) => (page.actions = ids.map((id) => listed(id, { theirs: 'beto-dev' })));

    it.each([
      ['pr.merge', {}, 'Mergear el pull request #27'],
      ['item.act', { action: 'auto-merge-on' }, 'Activar el auto-merge del pull request #27'],
    ] as const)('waits on a card that says whose it is and on which commit: %s', async (name, given, title) => {
      // Arrange
      theirs('merge', 'auto-merge-on');

      // Act
      const row = await asked(name === 'item.act' ? 'auto-merge-on' : name, given);

      // Assert
      expect(row).toMatchObject({ status: 'pending', headSha: HEAD, card: { title, theirs: { author: 'beto-dev', ref: '#27', commit: HEAD.slice(0, 7) } } });
      expect(row.card?.notes[0]).toBe('El pull request #27 es de beto-dev.');
      expect(done()).toEqual([]);
    });

    it('is merged once who asked confirms it, with the commit of the card', async () => {
      // Arrange
      theirs('merge');
      const row = await asked('pr.merge');

      // Act
      const other = await click(row.id, 'confirm', 'otra');
      const confirmed = await click(row.id, 'confirm');

      // Assert
      expect(other.status).toBe(403);
      expect(confirmed).toMatchObject({ status: 200, body: { status: 'done' } });
      expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), ITEM, { decision: 'merge', headSha: HEAD }, undefined);
    });

    it.each(['merge', 'auto-merge-on'])('does nothing when other commits came before confirming %s', async (id) => {
      // Arrange
      theirs(id);
      const row = await asked(id === 'merge' ? 'pr.merge' : 'auto-merge-on');
      page.head = 'f'.repeat(40);

      // Act
      const confirmed = await click(row.id, 'confirm');

      // Assert
      expect(confirmed).toMatchObject({ status: 409, body: { status: 'stale' } });
      expect(done()).toEqual([]);
    });

    it('is approved at once, without confirming', async () => {
      // Arrange
      offer('approve');

      // Act
      const row = await asked('pr.approve');

      // Assert
      expect(row.status).toBe('done');
    });
  });

  it('refuses a change of code in the conversation’s own pull request: it’s made there (#1667)', async () => {
    // Act
    const row = await asked('pr.change', { item: '#27', text: 'Cambia el botón' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', card: null });
    expect(row.error).toContain('el cambio se hace aquí');
  });

  it('refuses what who asked can’t do in the repo any more', async () => {
    // Arrange
    offer('approve');
    page.acting.delete('persona');

    // Act
    const row = await asked('pr.approve');

    // Assert
    expect(row.status).toBe('refused');
    expect(row.error).toMatch(/^No tienes permiso/);
  });

  it('resolves at once an open thread of the PR, as the person, and refuses any other', async () => {
    // Arrange
    offer('resolve-thread');
    page.threads = [
      { id: 'T1', isResolved: false },
      { id: 'T2', isResolved: true },
    ];

    // Act
    const open = await asked('resolve-thread', { thread: 'T1' });
    const resolved = await asked('resolve-thread', { thread: 'T2' });
    const foreign = await asked('resolve-thread', { thread: 'T9' });

    // Assert
    expect(open).toMatchObject({ status: 'done', card: null, decidedBy: 'persona' });
    expect(acts.filesActionFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: { login: 'persona', token: '' } }),
      ITEM,
      { action: 'resolve', threadId: 'T1', resolved: true },
      undefined,
    );
    expect([resolved.error, foreign.error]).toEqual(['Esa conversación ya está resuelta.', 'Esa conversación no es de este pull request.']);
  });

  it('brings a preview up or down at once, on the app the page would pick', async () => {
    // Arrange
    page.actions = [listed('preview', { apps: ['web', 'admin'], app: 'web' }), listed('preview-stop', { apps: ['web', 'admin'], app: 'web' })];

    // Act
    const up = await asked('preview.up', { app: 'admin' });
    const down = await asked('preview-stop');
    const unknown = await asked('preview.up', { app: 'tienda' });

    // Assert
    expect([up.status, down.status, unknown.status]).toEqual(['done', 'done', 'refused']);
    expect(acts.itemActionFor.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      { action: 'preview', app: 'admin' },
      { action: 'preview-stop', app: 'web' },
    ]);
  });

  it("reads the preview's link, app, commit and since when it's up, where Levantar la preview is offered", async () => {
    // Arrange
    offer('preview');
    page.preview = 'up';

    // Act
    const row = await asked('ronin', { path: '/api/read/preview' });

    // Assert
    expect(row.status).toBe('done');
    expect(brought(row)).toEqual({
      preview: { pr: 27, status: 'up', app: 'web', url: 'https://previews.example.com:20001', sha: 'b8e3781', since: '2026-12-21T10:00:00.000Z' },
    });
  });

  it('says a preview is on its way, paused without its link, or that it failed and why', async () => {
    // Arrange
    offer('preview');
    const { command } = await createCommand(db!, { repo: REPO, number: 27, kind: 'preview', args: { app: 'web' }, requestedBy: 'persona' });

    // Act
    const starting = await asked('ronin', { path: '/api/read/preview' });
    await finishCommand(db!, command.id, { error: 'Falta la variable API_TOKEN' });
    const failed = await asked('ronin', { path: '/api/read/preview' });
    page.preview = 'paused';
    const paused = await asked('ronin', { path: '/api/read/preview' });

    // Assert
    expect(brought(starting)).toMatchObject({ preview: { pr: 27, status: 'starting', app: 'web' } });
    expect(brought(failed)).toMatchObject({ preview: { status: 'failed', error: 'Falta la variable API_TOKEN' } });
    expect(brought(paused)).toMatchObject({ preview: { status: 'paused', since: '2026-12-21T12:00:00.000Z' } });
    expect(brought(paused).preview).not.toHaveProperty('url');
  });

  it("doesn't read the preview where the page doesn't offer Levantar la preview", async () => {
    // Arrange
    offer('approve');
    page.preview = 'up';

    // Act
    const row = await asked('ronin', { path: '/api/read/preview' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'La página no lo ofrece ahora.' });
  });

  it('answers preview.up with how the preview is, its link when it is up', async () => {
    // Arrange
    offer('preview');
    page.preview = 'up';

    // Act
    const row = await asked('preview.up', { text: 'Un pedido vencido' });

    // Assert
    expect(row.status).toBe('done');
    expect(row.result).toMatchObject({ preview: { status: 'up', url: 'https://previews.example.com:20001' } });
  });

  it('asks for data on the preview that is up, and stops what is loading (#1586)', async () => {
    // Arrange
    page.actions = [listed('preview-data', { text: { required: true, label: 'Qué cambiar', placeholder: '' } })];

    // Act
    const more = await asked('preview.data', { text: 'Que los pedidos sean de otro cliente' });
    const enough = await asked('preview.data', { stop: true });

    // Assert
    expect([more.status, enough.status]).toEqual(['done', 'done']);
    expect(acts.itemActionFor).toHaveBeenCalledTimes(1);
    expect((acts.itemActionFor.mock.calls[0] as unknown[])[2]).toEqual({ action: 'preview-data', text: 'Que los pedidos sean de otro cliente' });
  });

  it('brings a preview up from scratch only when the person asks for it (#1073)', async () => {
    // Arrange
    page.actions = [listed('preview', { apps: ['web'], app: 'web' })];

    // Act
    const up = await asked('preview.up', { fresh: true });

    // Assert
    expect(up.status).toBe('done');
    expect((acts.itemActionFor.mock.calls[0] as unknown[])[2]).toEqual({ action: 'preview', app: 'web', fresh: true });
  });

  it('brings a preview up with the data to prepare, as the page’s dialog sends it (#1082)', async () => {
    // Arrange
    page.actions = [listed('preview', { apps: ['web'], app: 'web' })];

    // Act
    const up = await asked('preview.up', { text: 'Un pedido vencido y un cliente sin dirección' });

    // Assert
    expect(up.status).toBe('done');
    expect((acts.itemActionFor.mock.calls[0] as unknown[])[2]).toEqual({ action: 'preview', app: 'web', text: 'Un pedido vencido y un cliente sin dirección' });
  });

  it('asks for an analysis at once, with no button of the page, saying what to look at and where it was asked (#1149)', async () => {
    // Arrange
    offer();

    // Act
    const done = await asked('pr.analyze', { focus: 'los cupones' });
    const refused = await asked('pr.analyze', {}, 'nadie');

    // Assert
    expect(done).toMatchObject({ status: 'done', result: { message: expect.stringContaining('Empezó el análisis') } });
    expect(analysis.askAnalysis).toHaveBeenCalledTimes(1);
    expect((analysis.askAnalysis.mock.calls[0] as unknown[])[2]).toEqual({
      by: 'persona',
      again: true,
      focus: 'los cupones',
      askedIn: conversation,
      onlyNew: false,
    });
    expect(refused).toMatchObject({ status: 'refused', error: expect.stringContaining('permiso') });
  });

  it('marks at once what holds up an answer, kept with the message it answers (#1149, part 5)', async () => {
    // Arrange
    offer();
    page.head = 'aaa';
    page.files = [{ path: 'src/coupons/controller.ts', status: 'added', additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+@Roles('cajero', 'admin')" }];
    const covered = {
      path: 'src/coupons/controller.ts',
      from: 1,
      snippet: "'cajero'",
      kind: 'covered',
      title: 'Solo cajeros',
      text: 'El controlador lo comprueba.',
    };

    // Act
    const done = await asked('pr.mark', { marks: [covered, { ...covered, from: 9, title: 'Fuera del diff' }] });
    const refused = await asked('pr.mark', { marks: [covered] }, 'nadie');

    // Assert
    expect(done).toMatchObject({ status: 'done', result: { marked: 1, message: expect.stringContaining('Quedó 1 marca') } });
    expect(await db!.selectFrom('pr_finding_answers').select(['conversation_id', 'answer_to']).execute()).toEqual([
      { conversation_id: conversation, answer_to: message },
    ]);
    expect(refused).toMatchObject({ status: 'refused', error: expect.stringContaining('permiso') });
  });

  it('says so when an analysis of the PR was already being made (#1149)', async () => {
    // Arrange
    analysis.askAnalysis.mockResolvedValueOnce({ existing: true, row: {} });

    // Act
    const done = await asked('pr.analyze');

    // Assert
    expect(done.result).toEqual({ message: expect.stringContaining('Ya había un análisis en curso') });
    expect((analysis.askAnalysis.mock.calls[0] as unknown[])[2]).toMatchObject({ focus: null });
  });

  it('says what the page offers and the threads to resolve, for /api/read/page', async () => {
    // Arrange
    offer('approve', 'resolve-thread', 'live-edit');
    page.threads = [{ id: 'T1', isResolved: false, path: 'src/cart.ts', line: 4, comments: [{ author: 'otra', body: '¿Y si está vacío?' }] } as never];

    // Act
    const row = await asked('ronin', { path: '/api/read/page' });

    // Assert
    expect(row.status).toBe('done');
    expect(brought(row)).toEqual({
      actions: [
        { name: 'pr.approve', label: 'Aprobar', help: 'Ayuda de approve.', card: true },
        { name: 'ronin', action: 'resolve-thread', label: 'Resolver conversación', help: 'Ayuda de resolve-thread.', card: false },
      ],
      threads: [{ thread: 'T1', path: 'src/cart.ts', line: 4, author: 'otra', text: '¿Y si está vacío?' }],
    });
  });

  it('closes the pull request at once as who asked, and the page shows its card done', async () => {
    // Arrange
    offer('close-pr');

    // Act
    const card = await asked('close-pr', { reason: 'Otro enfoque' });

    // Assert
    expect(chatActionView(card, 'persona')).toMatchObject({
      id: card.id,
      status: 'done',
      title: 'Cerrar el pull request #27',
      outcome: 'Hecho.',
      url: 'https://example.test/pr/27',
      canConfirm: false,
      after: message,
    });
    expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: { login: 'persona', token: '' } }),
      ITEM,
      { decision: 'close', closeIssue: false, text: 'Otro enfoque' },
      undefined,
    );
    expect(card.decidedBy).toBe('persona');
  });

  it('still confirms a card left pending before, as who asked, and the page shows it done', async () => {
    // Arrange
    offer('close-pr');
    const card = await leftPending('close-pr', { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] }, null, { reason: 'Otro enfoque' });

    // Act
    const confirmed = await click(card.id, 'confirm');

    // Assert
    expect(confirmed).toMatchObject({ status: 200, body: { id: card.id, status: 'done', outcome: 'Hecho.', canConfirm: false } });
    expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: { login: 'persona', token: 't' } }),
      ITEM,
      { decision: 'close', closeIssue: false, text: 'Otro enfoque' },
      undefined,
    );
    expect((await getChatAction(db!, card.id))?.decidedBy).toBe('persona');
  });

  it('posts a comment at once as the person, and leaves its Publicar card with the text whole (#959)', async () => {
    // Arrange
    offer('comment');
    const body = 'Probé el carrito vacío en el teléfono y funciona.';

    // Act
    const card = await asked('comment', { body });

    // Assert
    expect(card).toMatchObject({ status: 'done', decidedBy: 'persona' });
    expect(card.card).toEqual({
      title: 'Comentar en el pull request #27',
      button: 'Publicar',
      text: { label: 'Comentario', value: body },
      notes: ['Ayuda de comment.'],
    });
    expect(chatActionView(card, 'persona')).toMatchObject({ status: 'done', url: 'https://example.test/pr/27#comment-1' });
    expect(acts.commentFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ session: { login: 'persona', token: '' } }), ITEM, undefined, body);
  });

  it('refuses a comment on an issue the page doesn’t have (#959)', async () => {
    // Arrange
    offer('comment');

    // Act
    const row = await asked('comment', { body: 'Hola', on: 'issue' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'Esta página no tiene un issue.' });
    expect(acts.commentFor).not.toHaveBeenCalled();
  });

  it('shows closed a card kept from before of an action the page no longer has, and does nothing when it is confirmed', async () => {
    // Arrange
    const old = async (status: 'pending' | 'failed') => {
      const row = await askChatAction(db!, {
        conversationId: conversation,
        messageN: message,
        repo: REPO,
        item: ITEM,
        name: 'spec.stop',
        action: 'spec-stop',
        input: {},
        askedBy: 'persona',
      });
      await moveChatAction(db!, row.id, ['asking'], status, { card: { title: 'Detener el spec del issue #12', button: 'Detener el spec', notes: [] } });

      return (await getChatAction(db!, row.id))!;
    };
    const waiting = await old('pending');
    const failed = await old('failed');

    // Act
    const views = [waiting, failed].map((row) => chatActionView(row, 'persona'));
    const confirmed = await click(waiting.id, 'confirm');

    // Assert
    const closed = { status: 'cancelled', canConfirm: false, outcome: 'Ya no existe: el spec se detiene al cerrar su issue, desde Acciones.' };
    expect(views).toEqual([expect.objectContaining(closed), expect.objectContaining(closed)]);
    expect(confirmed).toMatchObject({ status: 409, body: { status: 'stale' } });
    expect(Object.values(acts).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  it('lets only who asked confirm or cancel a card left pending', async () => {
    // Arrange
    offer('merge');
    const card = await leftPending('pr.merge', { title: 'Mergear el pull request #27', button: 'Mergear', notes: [] }, HEAD);

    // Act
    const confirmed = await click(card.id, 'confirm', 'otra');
    const cancelled = await click(card.id, 'cancel', 'otra');

    // Assert
    expect([confirmed.status, cancelled.status]).toEqual([403, 403]);
    expect((await getChatAction(db!, card.id))?.status).toBe('pending');
    expect(acts.decideFor).not.toHaveBeenCalled();
  });

  it('leaves a cancelled card undone, and a second click finds it so', async () => {
    // Arrange
    offer('approve');
    const card = await leftPending('pr.approve', { title: 'Aprobar el pull request #27', button: 'Aprobar', notes: [] }, HEAD);

    // Act
    const cancelled = await click(card.id, 'cancel');
    const late = await click(card.id, 'confirm');

    // Assert
    expect(cancelled.body).toMatchObject({ status: 'cancelled', outcome: 'Sin hacer.' });
    expect(late).toMatchObject({ status: 409, body: { status: 'cancelled', error: 'Esa tarjeta ya no espera una respuesta.' } });
    expect(acts.decideFor).not.toHaveBeenCalled();
  });

  it('leaves a card left pending stale when the permission went before the click, or the page stopped offering it', async () => {
    // Arrange
    offer('approve', 'close-pr');
    const approve = await leftPending('pr.approve', { title: 'Aprobar el pull request #27', button: 'Aprobar', notes: [] }, HEAD);
    const close = await leftPending('close-pr', { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] });

    // Act
    const withoutPermission = await click(approve.id, 'confirm', 'persona', accessOf('persona', false));
    page.actions = [];
    const notOffered = await click(close.id, 'confirm');

    // Assert
    expect(withoutPermission.status).toBe(409);
    expect(withoutPermission.body).toMatchObject({ status: 'stale', error: expect.stringMatching(/^No tienes permiso/) });
    expect(notOffered).toMatchObject({ status: 409, body: { status: 'stale', error: 'La página no lo ofrece ahora.' } });
    expect(acts.decideFor).not.toHaveBeenCalled();
  });

  it('says why GitHub refused it, and trying again does it at once on a new card', async () => {
    // Arrange
    offer('request-changes');
    acts.filesActionFor.mockRejectedValueOnce(new DomainError('GitHub no respondió: vuelve a intentarlo.', { status: 502 }));
    const card = await asked('request-changes', { body: 'Falta un test' });

    // Act
    const again = await click(card.id, 'retry');

    // Assert
    expect(chatActionView(card, 'persona')).toMatchObject({ status: 'failed', outcome: 'GitHub no respondió: vuelve a intentarlo.' });
    const submit = { action: 'submit', event: 'REQUEST_CHANGES', text: 'Falta un test', commitId: HEAD };
    expect(acts.filesActionFor.mock.calls).toEqual([
      [expect.anything(), ITEM, submit, undefined],
      [expect.anything(), ITEM, submit, undefined],
    ]);
    expect(again).toMatchObject({ status: 200, body: { status: 'done', canConfirm: false, text: { label: 'Qué hay que cambiar', value: 'Falta un test' } } });
    expect(again.body.id).not.toBe(card.id);
  });

  it('runs it once when it is taken twice', async () => {
    // Arrange
    offer('merge');
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'pr.merge',
      action: 'merge',
      input: {},
      askedBy: 'persona',
    });

    // Act
    await Promise.all([takeChatAction(row.id), takeChatAction(row.id)]);

    // Assert
    expect((await getChatAction(db!, row.id))?.status).toBe('done');
    expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), ITEM, { decision: 'merge', headSha: HEAD }, undefined);
  });

  it('fails on starting what it left running, and takes what is still asking', async () => {
    // Arrange
    offer('approve');
    const left = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'pr.approve',
      action: 'approve',
      input: {},
      askedBy: 'persona',
    });
    await moveChatAction(db!, left.id, ['asking'], 'running');
    const waiting = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'close-pr',
      action: 'close-pr',
      input: {},
      askedBy: 'persona',
    });
    offer('approve', 'close-pr');

    // Act
    const stop = await startChatActionListener(null);

    // Assert
    expect(await getChatAction(db!, left.id)).toMatchObject({ status: 'failed', error: ORPHAN });
    await vi.waitFor(async () => expect((await getChatAction(db!, waiting.id))?.status).toBe('done'));
    expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), ITEM, expect.objectContaining({ decision: 'close' }), undefined);
    stop();
  });
});
