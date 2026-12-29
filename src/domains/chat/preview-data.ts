import { sql } from 'kysely';
import type { DataRow } from '@ui/components/conversation/types.js';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { getConversation } from './store-conversations.js';
import { toMessage, updateMessage, type MessageRow } from './store-messages.js';
import type { ChatMessage, Conversation } from './types.js';

// The data a preview loads, in its pull request's conversation (#1586): one
// message of ronin's per load, with a line for each datum. The preview's
// worker writes it as it goes (preview-talk.ts), and the
// chat stops it, or tries again one that failed.

export const PREVIEW_DATA = 'preview-data';

// To the worker that loads it. It says neither a repo nor a login, so no
// page hears it (apps/api's events.ts).
export const PREVIEW_DATA_CONTROL = 'preview-data-control';

// start: on the base data. saved: the ones it had. adjust: asked of a preview up.
export type DataKind = 'start' | 'saved' | 'adjust';

export interface PreviewDataEvent {
  repo: string;
  pr: number;
  kind: DataKind;
  rows: DataRow[];
  // The SQL of the ones that failed, by row, to try them again. Never leaves the server.
  failed?: Record<string, unknown>;
  // When it was last written: one left halfway is told by it.
  at: string;
}

// `stop`: it stays with what's in. `move`: so it does, and what's left goes with what was just asked.
export type DataControl = { target: string; what: 'stop' | 'move' };

export const dataTarget = (repo: string, pr: number) => `${repo}#${pr}`;

export const tellData = (db: Db, repo: string, pr: number, what: DataControl['what']): void =>
  publishQuietly(db, { type: PREVIEW_DATA_CONTROL, target: dataTarget(repo, pr), what });

export const dataOf = (m: Pick<ChatMessage, 'event'>): PreviewDataEvent | null =>
  m.event?.code === PREVIEW_DATA && m.event.data ? (m.event.data as PreviewDataEvent) : null;

const STATES: Record<DataRow['state'], string> = { done: '', loading: ' (cargando)', waiting: ' (en espera)', failed: ' (no se pudo)' };

// Its lines as text, for the agent that reads the conversation.
export const dataLines = (m: Pick<ChatMessage, 'event'>): string =>
  (dataOf(m)?.rows ?? []).map((r) => `- ${r.what}${STATES[r.state]}${r.why ? `: ${r.why}` : ''}`).join('\n');

const isData = sql<boolean>`event->>'code' = ${PREVIEW_DATA}`;
const isLoading = sql<boolean>`status = 'working' and event->>'code' = ${PREVIEW_DATA}`;

// The last load a conversation tells, going on or over.
export const lastDataIn = (db: Db, conversationId: string): Promise<PreviewDataEvent | null> => lastWith(db, conversationId, isData);

// The one going on, if any.
export const loadingIn = (db: Db, conversationId: string): Promise<PreviewDataEvent | null> => lastWith(db, conversationId, isLoading);

async function lastWith(db: Db, conversationId: string, which: typeof isData): Promise<PreviewDataEvent | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('event')
    .where('conversation_id', '=', conversationId)
    .where(which)
    .orderBy('n', 'desc')
    .executeTakeFirst();

  return row ? (row.event as { data: PreviewDataEvent }).data : null;
}

// The message of a load that has this row.
export async function dataWithRow(db: Db, conversationId: string, rowId: string): Promise<{ message: ChatMessage; data: PreviewDataEvent } | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .selectAll()
    .where('conversation_id', '=', conversationId)
    .where(isData)
    .where(sql<boolean>`event->'data'->'rows' @> ${JSON.stringify([{ id: rowId }])}::jsonb`)
    .executeTakeFirst();
  const message = row ? toMessage(row as MessageRow) : null;
  const data = message ? dataOf(message) : null;

  return message && data ? { message, data } : null;
}

// Volver a intentar: the row loads again from now on. False when it isn't one
// that failed, or somebody already asked.
export async function claimRow(db: Db, conversation: Conversation, rowId: string): Promise<PreviewDataEvent | null> {
  const found = await dataWithRow(db, conversation.id, rowId);
  if (!found || found.message.status === 'working' || !found.data.failed?.[rowId]) return null;

  const { n } = found.message;
  const rows = found.data.rows.map((r) => (r.id === rowId ? loadingAgain(r) : r));
  const data = { ...found.data, rows, at: new Date().toISOString() };
  const taken = await db
    .updateTable('conversation_messages')
    .set({ status: 'working', ended_at: null, event: JSON.stringify({ code: PREVIEW_DATA, data }) })
    .where('conversation_id', '=', conversation.id)
    .where('n', '=', n)
    .where('status', '!=', 'working')
    .returning('n')
    .executeTakeFirst();
  if (!taken) return null;

  // Says it changed.
  await updateMessage(db, conversation, n, { status: 'working' });

  return data;
}

const loadingAgain = ({ why: _, ...row }: DataRow): DataRow => ({ ...row, state: 'loading' });

const HALFWAY_MS = 2 * 60_000;

// The loads whose worker went away. `busy`: whether one still works on that preview.
export async function closeLeftLoads(
  db: Db,
  repo: string,
  { busy, quietMs = HALFWAY_MS, now = Date.now() }: { busy: (pr: number) => Promise<boolean>; quietMs?: number; now?: number },
): Promise<void> {
  const rows = await db
    .selectFrom('conversation_messages')
    .select(['conversation_id', 'n', 'event'])
    .where(isLoading)
    .where(sql<boolean>`event->'data'->>'repo' = ${repo}`)
    .execute();
  for (const row of rows) {
    const { data } = row.event as { data: PreviewDataEvent };
    if (now - Date.parse(data.at) < quietMs || (await busy(data.pr))) continue;

    const conversation = await getConversation(db, row.conversation_id);
    if (!conversation) continue;

    const left = data.rows.flatMap((r): DataRow[] => {
      if (r.state === 'done' || r.state === 'failed') return [r];

      return data.failed?.[r.id] ? [{ ...r, state: 'failed', why: 'Se cortó antes de terminar.' }] : [];
    });
    await updateMessage(db, conversation, row.n, {
      text: left.length ? 'La carga de los datos se cortó. Quedaron estos:' : 'La carga de los datos se cortó.',
      status: 'done',
      event: { code: PREVIEW_DATA, data: { ...data, rows: left } },
    });
  }
}
