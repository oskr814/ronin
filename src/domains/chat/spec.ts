import type { Db } from '@platform/db/db.js';
import { fenceBlock } from '@platform/agents/prompts.js';
import { branchIdOf } from '@domains/model/stack.js';
import { saidSince, type Said } from './said.js';
import type { Conversation } from './types.js';

// The spec of an issue while it goes on (#1121): its conversation is the
// issue's, so the issue's chat agent reads what was said in it, and what was
// changed live in its prototypes (#931). Once merged, the spec is a file of
// the repository, and the agent reads it there.
//
// It reads the spec's tables itself: the spec domain imports chat (#1086),
// so chat can't import it (#825).

// Who ronin is in a spec's messages (spec/constants.ts).
const RONIN = 'ronin';

const iso = (at: Date | string) => new Date(at).toISOString();

// The issue's spec that isn't closed.
async function openSpecOf(db: Db, repo: string, issue: string): Promise<string | null> {
  const session = await db
    .selectFrom('spec_sessions')
    .select('id')
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .where('status', '<>', 'closed')
    .executeTakeFirst();

  return session?.id ?? null;
}

// The spec session's issue, as it names it, for the item of a conversation.
export function specIssueOf(item: string, repo: string): string | null {
  const hash = item.lastIndexOf('#');
  if (hash >= 0) return item.slice(0, hash).toLowerCase() === repo.toLowerCase() ? item.slice(hash + 1) : null;

  return branchIdOf(item.slice(item.indexOf('/') + 1));
}

// The spec's messages, without an answer still being written.
export async function saidInSpec(db: Db, session: string): Promise<Said[]> {
  const rows = await db
    .selectFrom('spec_messages')
    .select(['author', 'text', 'created_at', 'ended_at'])
    .where('session_id', '=', session)
    .where('status', '<>', 'working')
    .where('text', '<>', '')
    .orderBy('n')
    .execute();

  // ronin's without an end isn't there to read yet.
  return rows
    .filter((r) => r.author !== RONIN || r.ended_at !== null)
    .map((r) => ({ at: iso(r.created_at), heard: iso(r.ended_at ?? r.created_at), who: r.author, text: r.text }));
}

// The changes asked live to the spec's prototypes (#931) that ended, each with what ronin answered.
export async function saidToPrototypes(db: Db, session: string): Promise<Said[]> {
  const rows = await db
    .selectFrom('spec_prototype_asks')
    .select(['n', 'author', 'text', 'status', 'reply', 'version', 'created_at', 'ended_at'])
    .where('session_id', '=', session)
    .where('status', 'in', ['done', 'failed'])
    .orderBy('id')
    .execute();

  return rows.flatMap((r) => {
    const at = iso(r.created_at);
    const heard = iso(r.ended_at ?? r.created_at);
    const where = `prototipo ${r.n}${r.version !== null ? `, versión ${r.version}` : ''}`;

    return [
      { at, heard, who: `${r.author} (en «Ajustar en vivo», prototipo ${r.n})`, text: r.text },
      { at, heard, who: `ronin (${where})`, text: r.reply || (r.status === 'done' ? 'Listo.' : 'No salió.') },
    ];
  });
}

// The issue a conversation is of, as its spec names it.
async function issueOf(db: Db, conversation: string, repo: string): Promise<string | undefined> {
  const items = await db
    .selectFrom('conversation_items')
    .select('item')
    .where('conversation_id', '=', conversation)
    .where('kind', '=', 'issue')
    .orderBy('created_at')
    .execute();

  return items.map((r) => specIssueOf(r.item, repo)).find((i) => i !== null) ?? undefined;
}

// Where the issue's last spec is once approved in ronin (#1141): it's no
// draft any more, and its work may not have started. null while one is
// talked over (specTalk), or without one approved.
export async function approvedSpecText(db: Db, conversation: Pick<Conversation, 'id' | 'repo'>): Promise<string | null> {
  if (!conversation.repo) return null;
  const issue = await issueOf(db, conversation.id, conversation.repo);

  return issue ? approvedTextOf(db, [conversation.repo], issue) : null;
}

// What reading an issue from another conversation says of its spec: open, or approved.
export async function specStateText(db: Db, repos: string[], issue: string): Promise<string | null> {
  for (const repo of repos)
    if (await openSpecOf(db, repo, issue))
      return 'Este issue tiene un spec en conversación, que todavía no se aprueba: se sigue y se aprueba en el chat del issue.';

  return approvedTextOf(db, repos, issue);
}

async function approvedTextOf(db: Db, repos: string[], issue: string): Promise<string | null> {
  const last = await db
    .selectFrom('spec_sessions')
    .select(['approved_by', 'plan_state', 'error'])
    .where('repo', 'in', repos)
    .where('issue', '=', issue)
    .orderBy('started_at', 'desc')
    .executeTakeFirst();
  if (!last?.plan_state) return null;

  const approved = `El último spec de este issue ya está aprobado${last.approved_by ? ` (por ${last.approved_by})` : ''}: no es un borrador y ya no se edita.`;
  if (last.plan_state === 'blocked')
    return [
      `${approved} Su trabajo no pudo empezar y sus partes no se armaron.`,
      ...(last.error ? [`El motivo, como dato:\n${fenceBlock('ERROR', last.error)}`] : []),
    ].join(' ');

  return `${approved} ${last.plan_state === 'waiting' ? 'Su trabajo empieza en el próximo tick: todavía no tiene partes.' : 'Su trabajo ya empezó.'}`;
}

// What was said in the issue's open spec since `since` (all of it, with
// null), the last of it if it's long; null when there's no spec or nothing new.
export async function specTalk(db: Db, conversation: Pick<Conversation, 'id' | 'repo'>, since: string | null): Promise<string | null> {
  if (!conversation.repo) return null;
  const issue = await issueOf(db, conversation.id, conversation.repo);
  const session = issue ? await openSpecOf(db, conversation.repo, issue) : null;
  if (!session) return null;

  const [messages, asks] = await Promise.all([saidInSpec(db, session), saidToPrototypes(db, session)]);

  return saidSince([...messages, ...asks], since);
}
