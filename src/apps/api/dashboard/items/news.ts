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

// `asked`: when they asked for it.
type Finished = { keys: string[]; news: ItemNews; asked: string };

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

// A preview asked for, or asked for again.
const PREVIEWS = ['preview', 'preview-restart'];

// What the person asked for from the dashboard and an agent did; `kinds`, only those.
async function commandsEnded(db: Db, login: string, kinds?: string[]): Promise<Finished[]> {
  const rows = await db
    .selectFrom('commands')
    .select(['repo', 'number', 'work_id', 'status', 'created_at', 'finished_at'])
    .where('requested_by', '=', login)
    .where('status', 'in', ['done', 'failed'])
    .where('finished_at', '>', sql<Date>`now() - make_interval(days => ${COMMAND_DAYS})`)
    // With a run: the rest is done at once, in front of whoever asked. A preview may come up without one.
    .$if(kinds === undefined, (query) => query.where(sql<boolean>`jsonb_array_length(run_ids) > 0`))
    .$if(kinds !== undefined, (query) => query.where('kind', 'in', kinds!))
    .execute();

  return rows.map((row) => ({
    keys: [...(row.number !== null ? [`${row.repo}#${row.number}`] : []), ...(row.work_id !== null ? [`work:${row.work_id}`] : [])],
    news: { kind: row.status === 'failed' ? 'failed' : 'done', at: row.finished_at!.toISOString() },
    asked: row.created_at.toISOString(),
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

// Each item that's shown, with the keys of its runs and how the person's own work on it stands.
interface Shown {
  item: Item;
  own: Set<string>;
  work?: ItemNews;
  // Or someone else's, blocked.
  others?: ItemNews;
}

async function shownOf(db: Db, { login, onePerson, items, github, runs }: NewsOf): Promise<Shown[]> {
  const me = onePerson ? null : await userOfAsker(db, { login });
  const byKey = new Map<string, RunSummary[]>();
  for (const run of runs) byKey.set(itemKey(run), [...(byKey.get(itemKey(run)) ?? []), run]);

  return items
    .filter((item) => item.listed || item.runs > 0)
    .map((item) => {
      const gh = github.find((g) => g?.repo === item.repo);
      const work = gh?.issues.find((w) => w.id === item.id);
      const own = new Set([...itemRunKeys(item.id, gh), ...(work?.workId ? [`work:${work.workId}`] : [])]);
      const mine = onePerson || (me !== null && work?.responsible === me);
      const news = workNews(
        item,
        work,
        [...own].flatMap((key) => byKey.get(key) ?? []),
      );
      const others = !mine && news?.kind === 'blocked';

      return { item, own, ...(mine && news ? { work: news } : {}), ...(others ? { others: news } : {}) };
    });
}

export interface ItemEnds {
  item: Item;
  // How their own work on it stands, and the previews they asked for on it.
  work?: ItemNews;
  others?: ItemNews;
  previews: Array<ItemNews & { asked: string }>;
  seenAt: string | null;
}

// What ended of what the person asked for, for the browser's notices (#1197).
export async function endsOf(db: Db, of: NewsOf): Promise<ItemEnds[]> {
  const shown = await shownOf(db, of);
  const [previews, seen] = await Promise.all([
    commandsEnded(db, of.login, PREVIEWS),
    seenBy(
      db,
      of.login,
      shown.map(({ item }) => item.id),
    ),
  ]);

  return shown.map(({ item, own, work, others }) => ({
    item,
    ...(work ? { work } : {}),
    ...(others ? { others } : {}),
    previews: previews.filter((c) => c.keys.some((key) => own.has(key))).map((c) => ({ ...c.news, asked: c.asked })),
    seenAt: seen.get(item.id) ?? null,
  }));
}

// By the item's id, only the ones with something new.
export async function newsOf(db: Db, of: NewsOf): Promise<Map<string, ItemNews>> {
  const shown = await shownOf(db, of);
  const chats = new Map(shown.map(({ item }) => [item.id, chatIds(item)]));
  const [commands, replied, seen] = await Promise.all([
    commandsEnded(db, of.login),
    answers(db, of.login, [...new Set([...chats.values()].flat())]),
    seenBy(
      db,
      of.login,
      shown.map(({ item }) => item.id),
    ),
  ]);

  const found = new Map<string, ItemNews>();
  for (const { item, own, work } of shown) {
    // While an agent is on it, what ended before is old: its row says it's going.
    const ofCommands = item.status === 'running' ? [] : commands.filter((c) => c.keys.some((key) => own.has(key))).map((c) => c.news);
    const until = seen.get(item.id) ?? '';
    const ended = [...(work ? [work] : []), ...ofCommands].filter((news) => news.at > until);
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
