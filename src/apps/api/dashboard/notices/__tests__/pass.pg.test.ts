import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { RunSummary } from '@platform/agents/runs.js';
import { addDevice, devicesOf } from '@platform/notify/push/devices.js';
import { forgetPushKeys } from '@platform/notify/push/keys.js';
import type { Device } from '@platform/notify/push/devices.js';
import type { Notice, Sent } from '@platform/notify/push/send.js';
import type { Access } from '@domains/access/types.js';
import { buildItems } from '@apps/api/dashboard/items/list.js';
import { markSeen } from '@apps/api/dashboard/items/news.js';
import type { IssueView, OpenPr, RepoGithub } from '@apps/api/dashboard/items/types.js';
import { noticesPass } from '../pass.js';
import { chooseDetail, chooseKind } from '../store.js';
import type { World } from '../world.js';

// What each person who turned the browser's notices on is told (#1197), against a real Postgres.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#12`;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/reach.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/reach.js')>()),
  install: () => ({ people: 'many' }),
}));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();

  return { ...real, config: { ...real.config, connectionsKey: 'k'.repeat(40) } };
});
const sees = vi.hoisted(() => ({ repos: ['northwind/shoppingcart'] }));
vi.mock('@apps/api/dashboard/chat/workspace.js', () => ({ workspaceRepos: async () => sees.repos }));
vi.mock('@apps/api/dashboard/chat/actions/check.js', () => ({
  personOf: async (login: string) => ({
    session: { login, token: '' },
    access: { admin: false, repos: sees.repos.map((repo) => ({ repo, role: 'todo', perms: {} })) } as unknown as Access,
  }),
}));

const run = (fields: Partial<RunSummary> = {}): RunSummary => ({
  runId: 'r1',
  repo: REPO,
  taskType: 'fix-issue',
  label: '#12',
  issueNumber: 12,
  account: 'a',
  worktree: '/w',
  startedAt: minutesAgo(20),
  endedAt: minutesAgo(10),
  state: 'ok',
  steps: 1,
  ...fields,
});

describe.skipIf(!TEST_DATABASE_URL)('noticesPass', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let ana: string;
  let sent: Array<{ to: string; notice: Notice }>;
  let answer: Sent;

  beforeAll(async () => {
    forgetPushKeys();
    ({ db, drop } = await testDb());
    ana = String((await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow()).id);
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    for (const table of ['push_devices', 'notice_people', 'notices', 'item_seen', 'commands', 'conversations'] as const) await db.deleteFrom(table).execute();
    sent = [];
    answer = 'sent';
    sees.repos = [REPO];
  });

  const device = (name = 'Chrome en Linux') =>
    addDevice(db, 'ana', { endpoint: `https://fcm.googleapis.com/fcm/send/${name.replace(/ /g, '-')}`, p256dh: 'p', auth: 'a', name });
  const world = (work: Partial<IssueView> = {}, pr: Partial<OpenPr> = {}, runs = [run()]): World => {
    const issue = {
      id: ITEM,
      key: ITEM,
      number: 12,
      title: 'Exporta los pedidos',
      url: 'u',
      status: 'in-progress',
      responsible: ana,
      slices: [{ index: 0, title: 'Fix', checked: false, prNumber: 20 }],
      ...work,
    } as IssueView;
    const change = {
      number: 20,
      title: 'x',
      url: 'u',
      author: 'bot',
      isDraft: false,
      headRefName: 'b',
      baseRefName: 'main',
      reviewDecision: '',
      checks: [],
      ...pr,
    };
    const github = [{ repo: REPO, fetchedAt: '', issues: [issue], openIssues: [], prs: [change], prIssue: {}, previews: [], blocks: {} } as RepoGithub];

    return { entries: [], items: buildItems([REPO], runs, github), github, runs, reviews: false };
  };
  const quiet = () => world({}, { checks: [{ name: 'test', outcome: 'pending' }] });
  const blocked = () => world({ status: 'blocked', block: { reason: 'Falta una respuesta', url: 'u', at: minutesAgo(3) } });
  const pass = (of: World) =>
    noticesPass(db, {
      world: async () => of,
      send: async (to: Device, notice: Notice) => {
        sent.push({ to: to.name, notice });

        return answer;
      },
    });
  // Turned on with nothing to tell.
  const started = async () => {
    await device();
    await pass(quiet());
    await db
      .updateTable('notice_people')
      .set({ started_at: minutesAgo(60) })
      .execute();
  };

  it('reads nothing while nobody has them on', async () => {
    const read = vi.fn();

    await noticesPass(db, { world: read });

    expect(read).not.toHaveBeenCalled();
  });

  it("doesn't tell what was already there when they were turned on", async () => {
    await device();
    const of = blocked();

    // A repository read only on the second pass.
    await pass(quiet());
    await pass(of);
    await pass(of);

    expect(sent).toEqual([]);
  });

  it('tells a block once, in each device, with what it needs', async () => {
    await started();
    await device('Chrome en Android');

    const of = blocked();
    await pass(of);
    await pass(of);

    expect(sent.map((one) => one.to).sort()).toEqual(['Chrome en Android', 'Chrome en Linux']);
    expect(sent[0]!.notice).toEqual({
      title: 'Se bloqueó: Exporta los pedidos',
      body: 'Falta una respuesta',
      path: `/${REPO}/issues/12`,
      tag: ITEM,
      urgent: true,
    });
  });

  it('asks for the review once the checks pass, and not before', async () => {
    // Arrange
    await started();
    const at = quiet().runs;

    // Act
    await pass(world({}, { checks: [{ name: 'test', outcome: 'pending' }] }, at));
    const before = sent.length;
    await pass(world({}, { checks: [{ name: 'test', outcome: 'passed' }] }, at));

    // Assert
    expect(before).toBe(0);
    expect(sent.map((one) => one.notice)).toEqual([
      { title: 'Espera tu review: Exporta los pedidos', body: 'shoppingcart #20 · checks en verde', path: `/${REPO}/issues/12?tab=pr`, tag: ITEM },
    ]);
  });

  it("says nothing of what was seen on its page, of a repository they don't see, nor of someone else's work", async () => {
    // Arrange
    await started();
    const of = blocked();

    // Act
    await markSeen(db, 'ana', ITEM, of.items[0]!.block!.at);
    await pass(of);
    await db.deleteFrom('item_seen').execute();
    sees.repos = ['northwind/backoffice'];
    await pass(of);
    sees.repos = [REPO];
    await pass({ ...of, github: of.github.map((gh) => ({ ...gh, issues: gh.issues.map((issue) => ({ ...issue, responsible: '999' })) })) });

    // Assert
    expect(sent).toEqual([]);
  });

  it("doesn't tell a kind turned off, nor later once it's on again", async () => {
    await started();
    const of = blocked();

    await chooseKind(db, 'ana', 'block', false);
    await pass(of);
    await chooseKind(db, 'ana', 'block', true);
    await pass(of);

    expect(sent).toEqual([]);
  });

  it('without the detail, only says that something waits', async () => {
    await started();
    await chooseDetail(db, 'ana', false);

    await pass(blocked());

    expect(sent[0]!.notice).toMatchObject({ title: 'Un trabajo necesita tu atención' });
    expect(sent[0]!.notice.body).toBeUndefined();
  });

  it('tries again what could not be delivered, up to three times, and forgets a browser that took them off', async () => {
    // Arrange
    await started();
    const of = blocked();

    // Act
    answer = 'failed';
    for (let i = 0; i < 5; i++) await pass(of);
    const tries = sent.length;
    answer = 'gone';
    await pass(blocked());
    const fresh = (await devicesOf(db, 'ana')).length;
    await db
      .updateTable('push_devices')
      .set({ created_at: minutesAgo(10) } as never)
      .execute();
    await pass(blocked());

    // Assert
    expect(tries).toBe(3);
    expect(fresh).toBe(1);
    expect(await devicesOf(db, 'ana')).toEqual([]);
  });

  it('tells an answer that was not read, and opens its conversation', async () => {
    // Arrange
    await started();
    const space = await db
      .insertInto('workspaces')
      .values({ slug: 'northwind', name: 'Northwind', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const talk = await db
      .insertInto('conversations')
      .values({ kind: 'workspace', workspace_id: space.id, owner: 'ana', title: '¿Por qué tarda el reporte?' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const said = { conversation_id: talk.id, session_login: 'ana' };
    const write = (n: number, text: string, event: string | null = null) =>
      db
        .insertInto('conversation_messages')
        .values([
          { ...said, n, kind: 'person', author: 'ana', text: '¿Por qué?', status: 'done', event },
          { ...said, n: n + 1, kind: 'ronin', reply_to: n, text, status: 'done', ended_at: minutesAgo(1) },
        ])
        .execute();

    // Act
    await write(1, '**Lee todo** de una vez.\n\nSe puede partir.');
    await write(3, 'Tres puntos para hoy.', JSON.stringify({ code: 'brief' }));
    await write(5, 'El pago falla con cualquier cupón.\n\n340 errores.', JSON.stringify({ code: 'urgent' }));
    await pass(quiet());
    const first = sent.map((one) => one.notice);
    await write(7, 'Otra respuesta.');
    await db.insertInto('conversation_sessions').values({ conversation_id: talk.id, login: 'ana', read_n: 8 }).execute();
    await pass(quiet());

    // Assert
    const path = `/?w=northwind&chat=${talk.id}`;
    const tag = `chat:${talk.id}`;
    expect(first).toEqual([
      { title: 'Terminó: ¿Por qué tarda el reporte?', body: 'Lee todo de una vez.', path, tag },
      { title: 'El pago falla con cualquier cupón.', body: '340 errores.', path, tag, urgent: true },
    ]);
    expect(sent).toHaveLength(2);
  });

  it('tells the answer on an item already done, and not once its repository is not theirs', async () => {
    // Arrange
    await started();
    const talk = await db.insertInto('conversations').values({ kind: 'item', repo: REPO }).returning('id').executeTakeFirstOrThrow();
    const said = { conversation_id: talk.id, session_login: 'ana', status: 'done' };
    await db
      .insertInto('conversation_items')
      .values({ item: `${REPO}#7`, conversation_id: talk.id, kind: 'change' })
      .execute();
    await db
      .insertInto('conversation_messages')
      .values([
        { ...said, n: 1, kind: 'person', author: 'ana', text: '¿Por qué se cambió?' },
        { ...said, n: 2, kind: 'ronin', reply_to: 1, text: 'Por la zona horaria.', ended_at: minutesAgo(1) },
      ])
      .execute();

    // Act
    sees.repos = ['northwind/backoffice'];
    await pass(quiet());
    const hidden = sent.length;
    sees.repos = [REPO];
    await pass(quiet());

    // Assert
    expect(hidden).toBe(0);
    expect(sent[0]!.notice).toMatchObject({ title: 'Terminó: ¿Por qué se cambió?', path: `/${REPO}/pull/7?chat=${talk.id}` });
  });

  it('tells more than three at once as one', async () => {
    await started();
    const command = { repo: REPO, kind: 'preview', status: 'failed', requested_by: 'ana', run_ids: '[]' };
    const of = blocked();
    const items = [13, 14, 15, 16].map((number) => ({ ...of.items[0]!, id: `${REPO}#${number}`, number, slices: undefined, status: 'waiting' as const }));
    await db
      .insertInto('commands')
      .values(items.map(({ number }) => ({ ...command, number, finished_at: minutesAgo(1) })))
      .execute();

    await pass({ ...of, items });

    expect(sent.map((one) => one.notice)).toEqual([{ title: '4 avisos nuevos', path: '/', tag: 'together' }]);
  });
});
