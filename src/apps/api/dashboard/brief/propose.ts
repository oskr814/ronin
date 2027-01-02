import type { Db } from '@platform/db/db.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { isBriefConversation } from '@domains/chat/brief/store.js';
import {
  addProposal,
  listProposals,
  PROPOSE_ISSUES,
  proposalsById,
  rewriteProposal,
  tellProposals,
  type ProposalText,
  type ProposedIssue,
} from '@domains/chat/brief/proposals.js';
import { getMessage } from '@domains/chat/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { planned } from '@apps/api/dashboard/chat/actions/workspace.js';
import { workspaceIdOf, workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';

// The issues a brief proposes (#961), kept for the workspace: checked as
// they'd be created, and each one only once, whoever's brief found it.

interface Asked extends Omit<ProposalText, 'type'> {
  id?: string;
  worse?: string;
  repo?: string;
  type?: string;
}

export const isPropose = (row: Pick<ChatAction, 'action'>) => row.action === PROPOSE_ISSUES;

// tone: keep, answers to the agent.
const NOT_HERE = 'solo se proponen issues en la conversación del resumen: para crear uno que la persona pidió, `issues.create`';
const PROPOSED = 'Quedaron propuestos en una tarjeta, sin crear: la persona decide. No copies su texto.';
const CARD: ChatActionCard = { title: 'Issues propuestos', button: 'Crear', notes: [] };

// What one that exists asks for: rewritten, or why not.
function rewriting(had: ProposedIssue | undefined, asked: Asked): 'open' | 'discarded' | { why: string } {
  // tone: keep, answers to the agent.
  if (!had) return { why: `no hay un issue propuesto con el id ${asked.id}` };
  if (had.status === 'created' || had.status === 'creating')
    return { why: `«${had.title}» ya se creó${had.issue ? ` (${had.issue.ref})` : ''}: no lo propongas` };
  if (had.status === 'discarded' && !asked.worse)
    return { why: `«${had.title}» se descartó: vuelve a proponerlo solo si empeoró, y di qué cambió en \`worse\`` };

  return had.status;
}

// Another person's brief, at the same hour, may have proposed the same meanwhile.
async function meanwhile(db: Db, row: ChatAction, workspace: string, repos: string[]): Promise<ProposedIssue[]> {
  const message = row.messageN === null ? null : await getMessage(db, row.conversationId, row.askedBy, row.messageN);
  const since = message?.createdAt ?? row.createdAt;

  return (await listProposals(db, workspace, repos)).filter((p) => p.createdAt > since && p.proposedBy !== row.askedBy);
}

export async function runPropose(
  db: Db,
  row: ChatAction,
  person: Person,
): Promise<{ card: ChatActionCard; result: Record<string, unknown> } | { why: string }> {
  if (!isWorkspaceItem(row.item) || !(await isBriefConversation(db, row.conversationId))) return { why: NOT_HERE };
  const workspace = workspaceIdOf(row.item);
  const entries = await workspaceRepos(db, workspace, person.access);
  const may = entries.map((e) => e.productRepo).filter((repo) => can(person.access, repo, 'acciones'));
  const asked = row.input.issues as Asked[];
  const before = await proposalsById(
    db,
    asked.flatMap((a) => a.id ?? []),
  );

  // All of them or none: it's asked for again whole.
  const ready: Array<{ text: ProposalText; repo: string; id?: string; from?: 'open' | 'discarded' }> = [];
  for (const one of asked) {
    const had = one.id ? before.find((p) => p.id === one.id && p.workspaceId === workspace) : undefined;
    const from = one.id ? rewriting(had, one) : undefined;
    if (typeof from === 'object') return from;

    const plan = await planned({ ...one, repo: had?.repo ?? one.repo }, entries, may);
    if (typeof plan === 'string') return { why: plan };
    const text = { title: one.title, body: one.body, reason: one.worse ?? one.reason, type: plan.type?.asked ? plan.type.name : null };
    ready.push({ text, repo: plan.entry.productRepo, ...(had && from ? { id: had.id, from } : {}) });
  }

  const others = row.input.checked ? [] : await meanwhile(db, row, workspace, [...new Set(ready.filter((r) => !r.id).map((r) => r.repo))]);
  if (others.length) {
    const list = others.map((p) => `${p.id} · ${p.repo} · ${p.title}`).join('; ');

    // tone: keep, an answer to the agent.
    return {
      why: `mientras tanto otra persona propuso: ${list}. Si es la misma causa, no lo propongas; si los tuyos son otros, vuelve a pedirlos con "checked": true`,
    };
  }

  const kept: string[] = [];
  for (const { text, repo, id, from } of ready) {
    const made =
      id && from ? await rewriteProposal(db, id, from, text) : await addProposal(db, { ...text, repo, workspaceId: workspace, proposedBy: row.askedBy });
    if (made) kept.push(made.id);
  }
  // tone: keep, an answer to the agent.
  if (!kept.length) return { why: 'alguien los decidió mientras tanto' };
  await tellProposals(db, workspace);

  return { card: CARD, result: { proposals: kept, message: PROPOSED } };
}

// One as whoever looks sees it, with how it is now.
export interface ProposedIssueView {
  id: string;
  repo: string;
  title: string;
  body: string;
  reason: string;
  type?: string;
  status: ProposedIssue['status'];
  by?: string;
  issue?: NonNullable<ProposedIssue['issue']>;
  at: string;
  canDecide: boolean;
}

export const proposalView = (p: ProposedIssue, access: Access): ProposedIssueView => ({
  id: p.id,
  repo: p.repo,
  title: p.title,
  body: p.body,
  reason: p.reason,
  ...(p.type ? { type: p.type } : {}),
  status: p.status,
  ...(p.decidedBy ? { by: p.decidedBy } : {}),
  ...(p.issue ? { issue: p.issue } : {}),
  at: p.createdAt,
  canDecide: p.status === 'open' && can(access, p.repo, 'acciones'),
});
