import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { sees } from '@domains/access/access.js';
import type { Access } from '@domains/access/types.js';
import { BRIEF_EVENT, TASK_EVENT, URGENT_EVENT } from '@domains/chat/brief/store.js';
import type { ChatMessage } from '@domains/chat/types.js';
import { nothingNew, plain } from '@apps/api/dashboard/brief/mail.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { pathOf } from '@apps/api/dashboard/chat/attention.js';
import type { Item } from '@apps/api/dashboard/items/list.js';
import type { Found } from './found.js';

// What the chat answered and the person hasn't read (#1197): what they asked
// for, something urgent, the morning's brief and what a task found.

const DAYS = 4;

interface OpenedBy {
  id: string;
  kind: string;
}

async function unread(db: Db, login: string) {
  return (
    db
      .selectFrom('conversation_messages as m')
      .innerJoin('conversations as c', 'c.id', 'm.conversation_id')
      .innerJoin('conversation_messages as q', (join) => join.onRef('q.conversation_id', '=', 'm.conversation_id').onRef('q.n', '=', 'm.reply_to'))
      .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'c.id').on('s.login', '=', login))
      .leftJoin('workspaces as w', 'w.id', 'c.workspace_id')
      // A task's turn names its run.
      .leftJoin('brief_task_runs as r', (join) => join.on(sql<boolean>`q.event->'data'->>'ref' = 'task:' || r.id::text`))
      .leftJoin('brief_tasks as t', 't.id', 'r.task_id')
      .select([
        'c.id',
        'c.kind',
        'c.title',
        'c.repo',
        'c.workspace_id',
        'm.n',
        'm.text',
        'm.status',
        'm.ended_at',
        'q.event',
        'q.text as asked',
        'q.created_at as asked_at',
        'w.slug',
      ])
      .select(['r.status as run', 'r.ended_at as run_ended_at', 't.title as task', 't.tell'])
      .select((eb) =>
        eb
          .selectFrom('conversation_items as i')
          .select(sql<OpenedBy[]>`json_agg(json_build_object('id', i.item, 'kind', i.kind) order by i.kind)`.as('opened'))
          .whereRef('i.conversation_id', '=', 'c.id')
          .as('opened'),
      )
      .where('m.kind', '=', 'ronin')
      .where('m.status', 'in', ['done', 'failed'])
      .where('m.session_login', '=', login)
      .where('m.ended_at', '>', sql<Date>`now() - make_interval(days => ${DAYS})`)
      .where(sql<boolean>`m.n > greatest(coalesce(s.read_n, 0), coalesce(c.closed_n, 0))`)
      .where('q.kind', '=', 'person')
      .orderBy('m.ended_at')
      .execute()
  );
}

const linesOf = (text: string) =>
  plain(text, '')
    .split('\n')
    .map((line) => line.replace(/^[#>\s]+/, '').trim())
    .filter(Boolean);

type Row = Awaited<ReturnType<typeof unread>>[number];

// Where it's read: on its item's page, or the workspace's chat. Null when they don't see it any more.
async function placeOf(db: Db, row: Row, access: Access, items: Item[]): Promise<{ path: string; title?: string } | null> {
  if (row.workspace_id) {
    const theirs = (await workspaceRepos(db, row.workspace_id, access)).length > 0;

    return theirs && row.slug ? { path: `/?w=${encodeURIComponent(row.slug)}&chat=${row.id}` } : null;
  }
  if (!row.repo || !sees(access, row.repo)) return null;

  const opened = row.opened ?? [];
  const request = opened.map(({ id }) => /^P-(\d+)$/.exec(id)?.[1]).find(Boolean);
  const ids = opened.map(({ id }) => id);
  const item = items.find((one) => ids.includes(one.id) || one.prs?.some((n) => ids.includes(`${one.repo}#${n}`)));
  if (item) return { path: `${pathOf(item)}?chat=${row.id}`, title: item.title };
  if (request) return { path: `/pedidos/${request}?chat=${row.id}` };
  // Done long enough to be off the sidebar: its page is still there.
  const gone = opened.find(({ id }) => id.includes('/'));

  return gone ? { path: `${pathOf({ id: gone.id, kind: gone.kind === 'change' ? 'pr' : 'issue' })}?chat=${row.id}` } : null;
}

type Said = Pick<Found, 'kind' | 'title' | 'body' | 'urgent' | 'asked'> & { at?: string };

// What each kind of answer says; null when there's nothing to tell.
function saidOf(row: Row, about: string | undefined): Said | null {
  const event = row.event as ChatMessage['event'] | null;
  const failed = row.status === 'failed';
  const lines = linesOf(row.text);
  const [first = '', ...rest] = lines;
  if (!event) {
    const title = `${failed ? 'No se pudo responder' : 'Terminó'}: ${row.title ?? about ?? linesOf(row.asked)[0] ?? 'tu pregunta'}`;

    return { kind: 'answer', title, ...(first ? { body: first } : {}), asked: row.asked_at.toISOString() };
  }
  if (event.code === TASK_EVENT) return taskOf(row, first);
  if (failed || nothingNew(row.text)) return null;
  if (event.code === URGENT_EVENT) return { kind: 'urgent', title: first, body: rest.join(' ') || 'Urgente', urgent: true };

  return event.code === BRIEF_EVENT ? { kind: 'brief', title: 'Resumen de la mañana', body: lines.join(' ') } : null;
}

// Once its run is settled (brief/tasks/settle.ts), and as its person wants to be told.
function taskOf(row: Row, first: string): Said | null {
  const { run, tell, task } = row;
  if (!task || !row.run_ended_at || !run || !['found', 'none', 'failed'].includes(run)) return null;
  if (tell === 'never' || (tell === 'found' && run === 'none')) return null;
  const at = row.run_ended_at.toISOString();

  return run === 'failed' ? { kind: 'task', title: `No se pudo hacer: ${task}`, at } : { kind: 'task', title: task, ...(first ? { body: first } : {}), at };
}

export async function answersFor(db: Db, login: string, access: Access, items: Item[]): Promise<Found[]> {
  const found: Found[] = [];
  for (const row of await unread(db, login)) {
    const place = await placeOf(db, row, access, items);
    const said = place && saidOf(row, place.title);
    if (!said) continue;

    found.push({ at: row.ended_at!.toISOString(), ...said, key: `answer:${row.id}:${row.n}`, path: place.path, tag: `chat:${row.id}` });
  }

  return found;
}
