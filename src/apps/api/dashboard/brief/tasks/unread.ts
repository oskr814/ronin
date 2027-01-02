import type { Db } from '@platform/db/db.js';
import { sql } from 'kysely';

// Whether the person has something to read before a turn: what's quiet doesn't mark it read.
export async function unreadBefore(db: Db, conversation: string, login: string, turn: number): Promise<boolean> {
  const row = await db
    .selectFrom('conversation_messages as m')
    .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'm.conversation_id').on('s.login', '=', login))
    .select('m.n')
    .where('m.conversation_id', '=', conversation)
    .where('m.kind', '=', 'ronin')
    .where('m.status', 'in', ['done', 'failed'])
    .where('m.n', '<', turn)
    .where('m.n', '>', sql<number>`coalesce(s.read_n, 0)`)
    .executeTakeFirst();

  return row !== undefined;
}
