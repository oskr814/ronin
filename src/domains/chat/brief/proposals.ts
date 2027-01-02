import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { changed, getConversation } from '../store-conversations.js';

// The issues the briefs propose (#961). They are the workspace's: whoever
// decides one decides it for everyone. Each step is a conditional update, so
// two people never create the same one.
//
//   open ─┬─> creating ─┬─> created
//         │             └─> open        it couldn't be created
//         └─> discarded ──> open        proposed again, because it got worse

export type ProposalStatus = 'open' | 'creating' | 'created' | 'discarded';

export interface ProposedIssue {
  id: string;
  workspaceId: string;
  repo: string;
  title: string;
  body: string;
  reason: string;
  type: string | null;
  status: ProposalStatus;
  proposedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  triedAt: string | null;
  issue: { id: string; ref: string; url: string } | null;
  createdAt: string;
}

export type ProposalText = Pick<ProposedIssue, 'title' | 'body' | 'reason' | 'type'>;

// The action that leaves them in the chat (platform/actions/catalog/chat/briefs.ts).
export const PROPOSE_ISSUES = 'propose-issues';

// How long a decided one is still told to the next briefs.
const TOLD_DAYS = 30;
// One whose process went while creating it can be decided again.
const STUCK = sql<Date>`now() - interval '5 minutes'`;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ids = (all: readonly string[]) => all.filter((id) => UUID.test(id));

type Row = {
  id: string;
  workspace_id: string;
  repo: string;
  title: string;
  body: string;
  reason: string;
  type: string | null;
  status: string;
  proposed_by: string;
  decided_by: string | null;
  decided_at: Date | null;
  tried_at: Date | null;
  issue: ProposedIssue['issue'];
  created_at: Date;
};

const toProposal = (row: Row): ProposedIssue => ({
  id: row.id,
  workspaceId: String(row.workspace_id),
  repo: row.repo,
  title: row.title,
  body: row.body,
  reason: row.reason,
  type: row.type,
  status: row.status as ProposalStatus,
  proposedBy: row.proposed_by,
  decidedBy: row.decided_by,
  decidedAt: row.decided_at?.toISOString() ?? null,
  triedAt: row.tried_at?.toISOString() ?? null,
  issue: row.issue,
  createdAt: row.created_at.toISOString(),
});

export async function proposalsById(db: Db, all: readonly string[]): Promise<ProposedIssue[]> {
  const asked = ids(all);
  if (!asked.length) return [];
  const rows = (await db.selectFrom('proposed_issues').selectAll().where('id', 'in', asked).execute()).map(toProposal);

  return asked.flatMap((id) => rows.find((r) => r.id === id) ?? []);
}

// Those of some repositories, the newest first: the open ones, and with
// `decided`, those decided lately.
export async function listProposals(db: Db, workspaceId: string, repos: readonly string[], opts: { decided?: boolean } = {}): Promise<ProposedIssue[]> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('proposed_issues')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('repo', 'in', [...repos])
    .where((eb) =>
      eb.or([
        eb('status', 'in', ['open', 'creating']),
        ...(opts.decided ? [eb('decided_at', '>', sql<Date>`now() - ${TOLD_DAYS}::integer * interval '1 day'`)] : []),
      ]),
    )
    .orderBy('created_at', 'desc')
    .limit(60)
    .execute();

  return rows.map(toProposal);
}

export async function addProposal(db: Db, made: ProposalText & Pick<ProposedIssue, 'workspaceId' | 'repo' | 'proposedBy'>): Promise<ProposedIssue> {
  const row = await db
    .insertInto('proposed_issues')
    .values({
      workspace_id: made.workspaceId,
      repo: made.repo,
      title: made.title,
      body: made.body,
      reason: made.reason,
      type: made.type,
      proposed_by: made.proposedBy,
    })
    .returningAll()
    .executeTakeFirstOrThrow();

  return toProposal(row);
}

// Written again, while nobody decided it; a discarded one, only because it got worse (`from`).
export async function rewriteProposal(db: Db, id: string, from: 'open' | 'discarded', text: ProposalText): Promise<ProposedIssue | null> {
  const row = await db
    .updateTable('proposed_issues')
    .set({ ...text, status: 'open', decided_by: null, decided_at: null, updated_at: sql<string>`now()` })
    .where('id', '=', id)
    .where('status', '=', from)
    .returningAll()
    .executeTakeFirst();

  return row ? toProposal(row) : null;
}

// For whoever gets there first; null when somebody else decided it.
export async function claimProposal(db: Db, id: string, login: string): Promise<ProposedIssue | null> {
  if (!UUID.test(id)) return null;
  const row = await db
    .updateTable('proposed_issues')
    .set({ status: 'creating', decided_by: login, decided_at: sql<string>`now()`, updated_at: sql<string>`now()` })
    .where('id', '=', id)
    .where((eb) => eb.or([eb('status', '=', 'open'), eb.and([eb('status', '=', 'creating'), eb('updated_at', '<', STUCK)])]))
    .returningAll()
    .executeTakeFirst();

  return row ? toProposal(row) : null;
}

// Since when a retry looks for the one a try before may have made.
export async function noteTry(db: Db, id: string): Promise<void> {
  await db
    .updateTable('proposed_issues')
    .set({ tried_at: sql<string>`coalesce(tried_at, now())` })
    .where('id', '=', id)
    .execute();
}

export async function settleProposal(db: Db, id: string, issue: NonNullable<ProposedIssue['issue']> | null): Promise<void> {
  await db
    .updateTable('proposed_issues')
    .set({
      updated_at: sql<string>`now()`,
      ...(issue ? { status: 'created', issue: JSON.stringify(issue) } : { status: 'open', decided_by: null, decided_at: null }),
    })
    .where('id', '=', id)
    .where('status', '=', 'creating')
    .execute();
}

export async function discardProposal(db: Db, id: string, login: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const row = await db
    .updateTable('proposed_issues')
    .set({ status: 'discarded', decided_by: login, decided_at: sql<string>`now()`, updated_at: sql<string>`now()` })
    .where('id', '=', id)
    .where('status', '=', 'open')
    .returning('id')
    .executeTakeFirst();

  return row !== undefined;
}

// Which ones each card of a conversation left.
export async function proposalsOfCards(db: Db, conversation: string): Promise<Map<string, string[]>> {
  const rows = await db
    .selectFrom('chat_actions')
    .select(['id', 'result'])
    .where('conversation_id', '=', conversation)
    .where('action', '=', PROPOSE_ISSUES)
    .where('status', '=', 'done')
    .execute();

  return new Map(
    rows.map((r) => {
      const made = (r.result as { proposals?: unknown } | null)?.proposals;

      return [r.id, Array.isArray(made) ? made.filter((id): id is string => typeof id === 'string') : []] as const;
    }),
  );
}

// Every conversation with a card of any of them reads itself again: each person has their own.
export async function tellProposals(db: Db, workspaceId: string): Promise<void> {
  const rows = await db
    .selectFrom('chat_actions as a')
    .innerJoin('conversations as c', 'c.id', 'a.conversation_id')
    .select('c.id')
    .distinct()
    .where('c.workspace_id', '=', workspaceId)
    .where('a.action', '=', PROPOSE_ISSUES)
    .execute();
  for (const { id } of rows) {
    const conversation = await getConversation(db, id);
    if (conversation) changed(db, conversation);
  }
}
