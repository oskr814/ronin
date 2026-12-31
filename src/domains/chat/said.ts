import { readFile } from 'node:fs/promises';
import type { Attachment } from '@platform/agents/conversation/attachments.js';
import type { Db } from '@platform/db/db.js';
import type { ChatRef, Conversation } from './types.js';

// What was said in an issue's conversation, as an agent that isn't the
// chat's reads it: the spec's, and the one that adjusts its prototypes. The
// other half, what was said in the spec for the chat's agent, is spec.ts.

export interface Said {
  // Its place in the conversation.
  at: string;
  // When it was there to read: ronin's, when it ended.
  heard: string;
  who: string;
  text: string;
}

// How much of it goes in one turn: the last of it.
export const MAX_SAID = 20_000;

// More messages than this never fit in it.
const MAX_MESSAGES = 200;

const iso = (at: Date | string) => new Date(at).toISOString();

// Written from the preview (#1084): where, and what it pointed at.
function whoWrote(author: string, refs: ChatRef[]): string {
  const preview = refs.find((r) => r.kind === 'preview');
  if (!preview) return author;

  return `${author} (desde la preview, en ${preview.page}${preview.element ? `, sobre ${preview.element.label}` : ''})`;
}

// The conversation's messages that everybody sees, without an answer still being written.
// `after` and `upTo`: only the ones past that number, and up to that one (a part that closed, #1209).
export async function saidIn(db: Db, conversation: Pick<Conversation, 'id'>, after = 0, upTo: number | null = null): Promise<Said[]> {
  const rows = await db
    .selectFrom('conversation_messages')
    .select(['kind', 'author', 'text', 'refs', 'created_at', 'ended_at'])
    .where('conversation_id', '=', conversation.id)
    .where('kind', 'in', ['person', 'ronin'])
    .where('visible_to', 'is', null)
    .where('status', '<>', 'working')
    .where('text', '<>', '')
    .where('n', '>', after)
    .$if(upTo !== null, (q) => q.where('n', '<=', upTo!))
    .orderBy('n', 'desc')
    .limit(MAX_MESSAGES)
    .execute();

  // An answer that read messages while it was written goes after them, though it started before (moveToEnd).
  let at = '';

  return rows.reverse().map((r) => {
    const person = r.kind === 'person';
    const created = iso(r.created_at);
    if (created > at) at = created;

    return {
      at,
      heard: iso(person ? r.created_at : (r.ended_at ?? r.created_at)),
      who: person ? whoWrote(r.author ?? 'alguien', r.refs as ChatRef[]) : 'ronin',
      text: r.text,
    };
  });
}

// A file of a message that is text: whole, up to what goes of one message.
// One that is gone, or isn't text, only by its name.
async function attachedText(file: Attachment): Promise<string> {
  const isText = file.type.startsWith('text/') || file.type === 'application/json';
  const text = isText && file.path ? await readFile(file.path, 'utf8').catch(() => null) : null;
  if (text === null) return `[adjuntó ${file.name}]`;

  return `[adjuntó ${file.name}]\n${text.length > MAX_SAID ? `${text.slice(0, MAX_SAID)}\n[…recortado]` : text}`;
}

// What people wrote or attached in a conversation (#1649), without ronin's
// answers, for a run that works on its issue: it can't open the files.
export async function writtenIn(db: Db, conversation: Pick<Conversation, 'id'>, after = 0): Promise<Said[]> {
  const rows = await db
    .selectFrom('conversation_messages')
    .select(['author', 'text', 'refs', 'attachments', 'created_at'])
    .where('conversation_id', '=', conversation.id)
    .where('kind', '=', 'person')
    .where('visible_to', 'is', null)
    .where('n', '>', after)
    .orderBy('n', 'desc')
    .limit(MAX_MESSAGES)
    .execute();

  const said = await Promise.all(
    rows.reverse().map(async (r): Promise<Said> => {
      const at = iso(r.created_at);
      const files = await Promise.all((r.attachments as Attachment[]).map(attachedText));

      return { at, heard: at, who: whoWrote(r.author ?? 'alguien', r.refs as ChatRef[]), text: [r.text, ...files].filter(Boolean).join('\n\n') };
    }),
  );

  return said.filter((s) => s.text !== '');
}

// In order, only what came after `since` (all of it, with null), the last of
// it if it's longer than `max`, saying that the rest is left out; null when there's nothing.
export function saidSince(said: Said[], since: string | null, max = MAX_SAID): string | null {
  const lines = said
    .filter((s) => since === null || s.heard > since)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((s) => `${s.who}:\n${s.text}`);

  const kept: string[] = [];
  let size = 0;
  for (const line of [...lines].reverse()) {
    size += line.length;
    if (size > max && kept.length) break;

    kept.unshift(line.length > max ? `${line.slice(0, max)}\n[…recortado]` : line);
  }
  if (!kept.length) return null;

  return [...(kept.length < lines.length ? ['[…lo anterior se omite]'] : []), ...kept].join('\n\n---\n\n');
}
