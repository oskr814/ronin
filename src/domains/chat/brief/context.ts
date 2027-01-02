import type { Db } from '@platform/db/db.js';
import { ensureSession, listMessages, updateSession } from '../store.js';
import type { Conversation } from '../types.js';

// Each day's brief (#961) starts with a context of its own, unless they're
// talking in its conversation right now.
export async function startAnew(db: Db, conversation: Conversation, login: string): Promise<void> {
  const session = await ensureSession(db, conversation.id, login);
  if (session.status !== 'idle') return;
  const last = (await listMessages(db, conversation.id, login, { limit: 1 })).messages.at(-1)?.n ?? 0;

  await updateSession(db, conversation, login, { agentSession: null, contextFrom: last, toldN: last, contextUsed: null, contextWindow: null });
}
