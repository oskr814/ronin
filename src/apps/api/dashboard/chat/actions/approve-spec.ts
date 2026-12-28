import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { moveChatAction, type ChatAction, type ChatActionCard } from '@domains/chat/actions/store.js';
import { answering } from '@domains/spec/approve.js';
import { getSession, listMessages } from '@domains/spec/store.js';
import { itemContext } from '@apps/api/dashboard/items/service.js';
import { APPROVE_SPEC } from '@apps/api/dashboard/items/actions/list.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { localSpecOfItem } from '@apps/api/dashboard/spec/approve.js';
import { cardOf } from './card.js';
import { GONE, NO_PERMISSION } from './check.js';

// Aprobar el spec asked for in the chat. Its own session asks for it while
// it answers, when the page offers no button: an answer under way could
// still write in the spec. So it's held, and done when that answer ends
// (held.ts). Anything said in between, or an answer that failed, and it
// isn't done: what they'd approve isn't what they had asked for.

export const NO_SPEC = 'Este issue no tiene un spec en conversación.';
export const NO_DRAFT = 'El spec todavía no tiene un borrador.';
export const APPROVE_HELD_NOTE = 'Se aprueba cuando termine la respuesta en curso.';
export const SAID_MORE = 'La conversación siguió antes de aprobarlo: el spec no se aprobó.';
export const ANSWER_FAILED = 'La respuesta en curso no terminó bien: el spec no se aprobó.';
export const SPEC_ENDED = 'El spec terminó antes de aprobarse.';

export const isApproveSpec = (row: Pick<ChatAction, 'action'>) => row.action === 'approve-spec';

// Its card, and the session to wait for when it's answering.
export async function approveSpecCard(db: Db, row: ChatAction, person: Person): Promise<{ card: ChatActionCard; waits: string | null } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const spec = await localSpecOfItem(db, person.access, row.item);
  if (!spec) return { why: NO_SPEC };
  if (!spec.files.length) return { why: NO_DRAFT };

  const card = await cardOf(db, row, { repo: row.repo, ref: ctx.ref, pr: undefined, listed: { ...APPROVE_SPEC, place: 'head', confirm: true } });

  return { card, waits: (await answering(db, spec.id)) ? spec.id : null };
}

export const holdApproval = (db: Db, row: ChatAction, card: ChatActionCard, session: string) =>
  moveChatAction(db, row.id, ['asking'], 'held', { card: { ...card, notes: [APPROVE_HELD_NOTE, ...card.notes] }, result: { session } });

// A held one, on each notice of its spec: asked again once nothing is being
// answered, for the caller to take; null while it waits, or when it ended here.
export async function settleApproval(db: Db, row: ChatAction): Promise<ChatAction | null> {
  const session = typeof row.result?.session === 'string' ? await getSession(db, row.result.session) : null;
  if (session?.status === 'closed' && session.outcome === 'merged') {
    await moveChatAction(db, row.id, ['held'], 'done', { ...(session.approvedBy ? { decidedBy: session.approvedBy } : {}), result: { from: 'page' } });

    return null;
  }
  if (!session || session.status === 'closed') {
    await moveChatAction(db, row.id, ['held'], 'cancelled', { error: SPEC_ENDED });

    return null;
  }

  // Read before the messages: what's written after this is seen by the approval itself.
  if (await answering(db, session.id)) return null;

  const messages = await listMessages(db, session.id);
  const failed = messages.some((m) => m.n === row.spec?.n && m.status === 'failed');
  const more = messages.some((m) => m.createdAt > row.createdAt);
  if (failed || more) {
    await moveChatAction(db, row.id, ['held'], 'stale', { error: failed ? ANSWER_FAILED : SAID_MORE });

    return null;
  }

  return moveChatAction(db, row.id, ['held'], 'asking');
}
