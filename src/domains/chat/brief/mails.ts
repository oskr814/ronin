import type { Db } from '@platform/db/db.js';
import { BRIEF_EVENT, URGENT_EVENT, type Brief } from './store.js';

// What of a brief's conversation goes by email too (#961): each answer once,
// whole, as soon as it's written.

export interface BriefMail {
  urgent: boolean;
  text: string;
}

// Where its conversation is now: turned on, the old ones aren't sent.
async function lastSaid(db: Db, conversation: string): Promise<number> {
  const row = await db
    .selectFrom('conversation_messages')
    .select((eb) => eb.fn.max('n').as('n'))
    .where('conversation_id', '=', conversation)
    .executeTakeFirst();

  return Number(row?.n ?? 0);
}

export async function startMails(db: Db, brief: Pick<Brief, 'workspaceId' | 'login' | 'conversationId'>): Promise<void> {
  await db
    .updateTable('briefs')
    .set({ mailed_n: brief.conversationId ? await lastSaid(db, brief.conversationId) : 0 })
    .where('workspace_id', '=', brief.workspaceId)
    .where('login', '=', brief.login)
    .execute();
}

// Those to send now, taken: whoever takes them first sends them.
export async function takeMails(db: Db, brief: Brief): Promise<BriefMail[]> {
  if (!brief.mail || !brief.conversationId) return [];
  const rows = await db
    .selectFrom('conversation_messages as a')
    .innerJoin('conversation_messages as q', (join) => join.onRef('q.conversation_id', '=', 'a.conversation_id').onRef('q.n', '=', 'a.reply_to'))
    .select(['a.n', 'a.text', 'q.event'])
    .where('a.conversation_id', '=', brief.conversationId)
    .where('a.kind', '=', 'ronin')
    .where('a.status', '=', 'done')
    .where('a.n', '>', brief.mailedN)
    .orderBy('a.n')
    .execute();
  const ours = rows.flatMap(({ n, text, event }) => {
    const code = (event as { code?: string } | null)?.code;

    return code === BRIEF_EVENT || code === URGENT_EVENT ? [{ n, text, urgent: code === URGENT_EVENT }] : [];
  });
  const last = ours.at(-1);
  if (!last) return [];

  const taken = await db
    .updateTable('briefs')
    .set({ mailed_n: last.n })
    .where('workspace_id', '=', brief.workspaceId)
    .where('login', '=', brief.login)
    .where('mailed_n', '=', brief.mailedN)
    .returning('login')
    .executeTakeFirst();

  return taken ? ours.filter((m) => m.text.trim()).map(({ text, urgent }) => ({ text, urgent })) : [];
}
