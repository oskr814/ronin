import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ChatStatus } from '@domains/chat/types.js';

// A turn nobody wrote (#961) in its conversation, by its job's ref: how it is, and its answer.

interface Turn {
  n: number;
  status: ChatStatus;
}

export interface TurnState {
  asked: Turn;
  answer: Turn | null;
  // Still to be answered, or being answered.
  open: boolean;
  stopped: boolean;
}

const UNANSWERED: ChatStatus[] = ['queued', 'taken', 'told'];
export const waits = (turn: Turn) => UNANSWERED.includes(turn.status);

export async function turnOf(db: Db, conversation: string, ref: string): Promise<number | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('n')
    .where('conversation_id', '=', conversation)
    .where('kind', '=', 'person')
    .where(sql<string>`event->'data'->>'ref'`, '=', ref)
    .executeTakeFirst();

  return row?.n ?? null;
}

// How the turn `n` is, its last answer, and whether the person stopped it.
// What was written after it may have been answered with it.
export async function stateOf(db: Db, conversation: string, login: string, n: number): Promise<TurnState> {
  const rows = await db
    .selectFrom('conversation_messages')
    .select(['n', 'kind', 'status', 'reply_to', 'event'])
    .where('conversation_id', '=', conversation)
    .where('session_login', '=', login)
    .where('n', '>=', n)
    .orderBy('n')
    .execute();
  const replies = rows.filter((m) => m.kind === 'ronin' && m.reply_to !== null && m.reply_to >= n);
  const first = Math.min(...replies.map((m) => m.reply_to!));
  const last = replies.filter((m) => m.reply_to === first).at(-1);
  const asked: Turn = { n, status: rows.find((m) => m.n === n)!.status as ChatStatus };
  const answer: Turn | null = last ? { n: last.n, status: last.status as ChatStatus } : null;
  // Of this one: not of what came after its answer.
  const stopped = rows.some((m) => (m.event as { code?: string } | null)?.code === 'stopped' && !rows.some((p) => p.kind === 'person' && p.n > n && p.n < m.n));

  return { asked, answer, open: waits(asked) || answer?.status === 'working', stopped };
}
