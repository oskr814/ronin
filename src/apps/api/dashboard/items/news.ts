import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { itemKey, type RunSummary } from '@platform/agents/runs.js';
import { userOfAsker } from '@domains/model/responsible.js';
import { itemRunKeys, type Item } from './list.js';
import type { IssueView, RepoGithub } from './types.js';

// What each person hasn't seen of what they left to the agents, for the
// sidebar: an answer in a chat they wrote in, and the end of what they asked
// for (the work they delegated, or a command of theirs). An answer is news
// until its chat is read (chat/unread.ts); the rest, until its page is opened
// (item_seen).

export type NewsKind = 'reply' | 'done' | 'failed' | 'blocked';

export interface ItemNews {
  kind: NewsKind;
  at: string;
}

// The runs whose end says something of the work itself. The rest (a preview,
// a spike) are news to whoever asked for them, by their command.
const WORK_RUNS = new Set(['plan', 'fix-issue', 'implement-slice', 'fix-findings', 'review-pr']);

// How far back a command is looked for: what the sidebar shows of the runs.
const COMMAND_DAYS = 3;

export interface NewsOf {
  login: string;
  // An installation of one person: every delegated work is theirs.
  onePerson: boolean;
  items: Item[];
  github: Array<RepoGithub | undefined>;
  runs: RunSummary[];
}

type Finished = { keys: string[]; news: ItemNews };

const newest = (list: ItemNews[]): ItemNews | undefined => list.reduce<ItemNews | undefined>((a, b) => (a && a.at >= b.at ? a : b), undefined);

// How the work stands, once no agent is on it: blocked, failed, or with a
// pull request to look at. Between two of its steps, nothing yet.
export function workNews(item: Item, work: IssueView | undefined, runs: RunSummary[]): ItemNews | undefined {
  if (!work || work.undelegated || item.status === 'running' || work.paused) return undefined;
  if (item.status === 'blocked') return item.block ? { kind: 'blocked', at: new Date(item.block.at).toISOString() } : undefined;

  const last = newestRun(runs.filter((run) => WORK_RUNS.has(run.taskType)));
  if (!last?.endedAt) return undefined;
  if (last.state === 'error' || last.state === 'timeout') return { kind: 'failed', at: last.endedAt };
  if (last.state !== 'ok' || !item.pr || work.slices.some((slice) => slice.staged)) return undefined;

  return { kind: 'done', at: last.endedAt };
}

const newestRun = (runs: RunSummary[]) => runs.reduce<RunSummary | undefined>((a, b) => (a && a.startedAt >= b.startedAt ? a : b), undefined);

// What the person asked for from the dashboard and an agent did.
async function commandsEnded(db: Db, login: string): Promise<Finished[]> {
  const rows = await db
    .selectFrom('commands')
    .select(['repo', 'number', 'work_id', 'status', 'finished_at'])
    .where('requested_by', '=', login)
    .where('status', 'in', ['done', 'failed'])
    .where('finished_at', '>', sql<Date>`now() - make_interval(days => ${COMMAND_DAYS})`)
    // With a run: the rest is done at once, in front of whoever asked.
    .where(sql<boolean>`jsonb_array_length(run_ids) > 0`)
    .execute();

  return rows.map((row) => ({
    keys: [...(row.number !== null ? [`${row.repo}#${row.number}`] : []), ...(row.work_id !== null ? [`work:${row.work_id}`] : [])],
    news: { kind: row.status === 'failed' ? 'failed' : 'done', at: row.finished_at!.toISOString() },
  }));
}

// The last answer the person hasn't read in each conversation they wrote in, by its item.
async function answers(db: Db, login: string, items: string[]): Promise<Map<string, string>> {
  if (!items.length) return new Map();

  const rows = await db
    .selectFrom('conversation_items as i')
    .innerJoin('conversations as c', 'c.id', 'i.conversation_id')
    .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'c.id').on('s.login', '=', login))
    .innerJoin('conversation_messages as m', 'm.conversation_id', 'c.id')
    .select('i.item')
    .select(sql<Date>`max(coalesce(m.ended_at, m.created_at))`.as('at'))
    .where('i.item', 'in', items)
    .where('m.kind', '=', 'ronin')
    .where('m.status', 'in', ['done', 'failed'])
    .where(sql<boolean>`m.n > greatest(coalesce(s.read_n, 0), coalesce(c.closed_n, 0))`)
    .where(sql<boolean>`(m.visible_to is null or m.visible_to = ${login})`)
    .where(sql<boolean>`exists (select 1 from conversation_messages p where p.conversation_id = c.id and p.kind = 'person' and p.author = ${login})`)
    .groupBy('i.item')
    .execute();

  return new Map(rows.map((row) => [row.item, row.at.toISOString()]));
}

async function seenBy(db: Db, login: string, items: string[]): Promise<Map<string, string>> {
  if (!items.length) return new Map();

  const rows = await db.selectFrom('item_seen').select(['item', 'seen_at']).where('login', '=', login).where('item', 'in', items).execute();

  return new Map(rows.map((row) => [row.item, new Date(row.seen_at).toISOString()]));
}

// The ids its chat may have been opened by: its own, its pull requests' and its parts'.
function chatIds(item: Item): string[] {
  const prs = [...(item.prs ?? []), ...(item.pr ? [item.pr.number] : []), ...(item.slices ?? []).flatMap((s) => s.prNumber ?? [])];

  return [...new Set([item.id, ...prs.map((n) => `${item.repo}#${n}`), ...(item.slices ?? []).flatMap((s) => s.issue?.id ?? [])])];
}

// By the item's id, only the ones with something new.
export async function newsOf(db: Db, { login, onePerson, items, github, runs }: NewsOf): Promise<Map<string, ItemNews>> {
  const shown = items.filter((item) => item.listed || item.runs > 0);
  const chats = new Map(shown.map((item) => [item.id, chatIds(item)]));
  const [me, commands, replied, seen] = await Promise.all([
    onePerson ? null : userOfAsker(db, { login }),
    commandsEnded(db, login),
    answers(db, login, [...new Set([...chats.values()].flat())]),
    seenBy(
      db,
      login,
      shown.map((item) => item.id),
    ),
  ]);

  const byKey = new Map<string, RunSummary[]>();
  for (const run of runs) byKey.set(itemKey(run), [...(byKey.get(itemKey(run)) ?? []), run]);

  const found = new Map<string, ItemNews>();
  for (const item of shown) {
    const gh = github.find((g) => g?.repo === item.repo);
    const work = gh?.issues.find((w) => w.id === item.id);
    const keys = itemRunKeys(item.id, gh);
    const own = new Set([...keys, ...(work?.workId ? [`work:${work.workId}`] : [])]);

    const mine = onePerson || (me !== null && work?.responsible === me);
    const ofWork = mine
      ? workNews(
          item,
          work,
          [...own].flatMap((key) => byKey.get(key) ?? []),
        )
      : undefined;
    // While an agent is on it, what ended before is old: its row says it's going.
    const ofCommands = item.status === 'running' ? [] : commands.filter((c) => c.keys.some((key) => own.has(key))).map((c) => c.news);
    const until = seen.get(item.id) ?? '';
    const ended = [...(ofWork ? [ofWork] : []), ...ofCommands].filter((news) => news.at > until);
    const replies = chats.get(item.id)!.flatMap((id): ItemNews[] => (replied.has(id) ? [{ kind: 'reply', at: replied.get(id)! }] : []));

    const last = newest([...ended, ...replies]);
    if (last) found.set(item.id, last);
  }

  return found;
}

// The person saw it as it was at `at` (its news' own time). Never goes back.
export async function markSeen(db: Db, login: string, item: string, at: string): Promise<void> {
  await db
    .insertInto('item_seen')
    .values({ login, item, seen_at: at })
    .onConflict((oc) =>
      oc
        .columns(['login', 'item'])
        .doUpdateSet({ seen_at: at })
        .where('item_seen.seen_at', '<', sql<Date>`${at}::timestamptz`),
    )
    .execute();
}
