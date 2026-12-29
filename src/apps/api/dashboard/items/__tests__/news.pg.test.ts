import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { RunSummary } from '@platform/agents/runs.js';
import { buildItems } from '../list.js';
import { markSeen, newsOf } from '../news.js';
import type { IssueView, OpenPr, RepoGithub } from '../types.js';

// What each person hasn't seen of what they left to the agents, against a real Postgres.
const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#12`;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const run = (fields: Partial<RunSummary>): RunSummary => ({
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

const PR = {
  number: 20,
  title: 'El total',
  url: 'u',
  author: 'ronin-bot',
  isDraft: false,
  headRefName: 'ronin/12/slice-1',
  baseRefName: 'main',
  reviewDecision: '',
  checks: [],
} as OpenPr;

describe.skipIf(!TEST_DATABASE_URL)('newsOf', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let ana: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    ana = String((await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow()).id);
    await db.insertInto('users').values({ name: 'Luis', login: 'luis' }).execute();
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('item_seen').execute();
    await db.deleteFrom('commands').execute();
    await db.deleteFrom('conversations').execute();
  });

  async function news(login: string, runs: RunSummary[], work: Partial<IssueView> = {}, prs: OpenPr[] = [PR]) {
    const issue = {
      id: ITEM,
      key: ITEM,
      number: 12,
      title: 'El total',
      url: 'u',
      status: 'in-progress',
      responsible: ana,
      slices: [{ index: 0, title: 'Fix', checked: false, prNumber: 20 }],
      ...work,
    } as IssueView;
    const github: RepoGithub = { repo: REPO, fetchedAt: '', issues: [issue], openIssues: [], prs, prIssue: {}, previews: [], blocks: {} };

    return (await newsOf(db, { login, onePerson: false, items: buildItems([REPO], runs, [github]), github: [github], runs })).get(ITEM);
  }

  it('tells who delegated a work that it ended, and nobody else', async () => {
    const ended = run({});

    const [hers, his] = [await news('ana', [ended]), await news('luis', [ended])];

    expect(hers).toEqual({ kind: 'done', at: ended.endedAt });
    expect(his).toBeUndefined();
  });

  it('is news until the person sees it, and again when something else ends', async () => {
    // Arrange
    const first = run({});
    const second = run({ runId: 'r2', taskType: 'fix-findings', startedAt: minutesAgo(5), endedAt: minutesAgo(1) });

    // Act
    await markSeen(db, 'ana', ITEM, first.endedAt!);
    const seen = await news('ana', [first]);
    const again = await news('ana', [second, first]);
    await markSeen(db, 'ana', ITEM, second.endedAt!);
    await markSeen(db, 'ana', ITEM, first.endedAt!);
    const neverBack = await news('ana', [second, first]);

    // Assert
    expect(seen).toBeUndefined();
    expect(again).toEqual({ kind: 'done', at: second.endedAt });
    expect(neverBack).toBeUndefined();
  });

  it('says nothing between two steps of the work, nor while an agent is on it', async () => {
    const staged = { slices: [{ index: 0, title: 'Fix', checked: false, prNumber: null, staged: 'review' as const }] };

    expect(await news('ana', [run({})], staged, [])).toBeUndefined();
    expect(await news('ana', [run({ runId: 'r2', state: 'running', startedAt: minutesAgo(1), endedAt: undefined }), run({})])).toBeUndefined();
    expect(await news('ana', [run({ taskType: 'pr-question' })])).toBeUndefined();
  });

  it('tells a block and a failure apart', async () => {
    const at = minutesAgo(3);

    expect(await news('ana', [run({})], { status: 'blocked', block: { reason: 'Falta la zona horaria', url: 'u', at } })).toEqual({ kind: 'blocked', at });
    expect(await news('ana', [run({ state: 'error' })])).toMatchObject({ kind: 'failed' });
  });

  it('tells who asked for something that it is done, also on the work of someone else', async () => {
    // Arrange
    const command = { repo: REPO, number: 20, status: 'done', finished_at: minutesAgo(2) };
    await db
      .insertInto('commands')
      .values([
        { ...command, kind: 'preview', requested_by: 'luis', run_ids: '["r9"]' },
        // Without an agent: done in front of who asked.
        { ...command, kind: 'auto-merge-on', requested_by: 'ana', run_ids: '[]' },
      ])
      .execute();

    // Act
    const [his, hers] = [await news('luis', []), await news('ana', [])];

    // Assert
    expect(his).toMatchObject({ kind: 'done' });
    expect(hers).toBeUndefined();
  });

  it('tells an answer to who wrote in the chat, until they read it', async () => {
    // Arrange
    const { id } = await db.insertInto('conversations').values({ kind: 'item', repo: REPO }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('conversation_items').values({ item: ITEM, conversation_id: id, kind: 'issue' }).execute();
    const message = { conversation_id: id, text: 'x' };
    await db
      .insertInto('conversation_messages')
      .values([
        { ...message, n: 1, kind: 'person', author: 'ana', status: 'done' },
        { ...message, n: 2, kind: 'ronin', status: 'done', ended_at: minutesAgo(1) },
      ])
      .execute();

    // Act
    const [hers, his] = [await news('ana', []), await news('luis', [])];
    await markSeen(db, 'ana', ITEM, new Date().toISOString());
    const pageOpened = await news('ana', []);
    await db.insertInto('conversation_sessions').values({ conversation_id: id, login: 'ana', read_n: 2 }).execute();
    const read = await news('ana', []);

    // Assert
    expect(hers).toMatchObject({ kind: 'reply' });
    expect(his).toBeUndefined();
    expect(pageOpened).toMatchObject({ kind: 'reply' });
    expect(read).toBeUndefined();
  });
});
