import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { claimProposal, discardProposal, noteTry, proposalsById, settleProposal, tellProposals, type ProposedIssue } from '@domains/chat/brief/proposals.js';
import { failureOf } from '@apps/api/dashboard/chat/actions/check.js';
import { planned, refOf } from '@apps/api/dashboard/chat/actions/workspace.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { createIssueFor } from '@apps/api/dashboard/items/create-issue.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { proposalView, type ProposedIssueView } from './propose.js';

// «Crear 2 issues» and «Descartar» (#961): each one as Nuevo issue makes it,
// in the person's name. One somebody else decided stays as they left it.

export interface Decided {
  proposals: ProposedIssueView[];
  error?: string;
}

async function create(db: Db, person: Person, proposal: ProposedIssue, wake?: Wake): Promise<string | null> {
  const entries = await workspaceRepos(db, proposal.workspaceId, person.access);
  const claimed = await claimProposal(db, proposal.id, person.session.login);
  if (!claimed) return null;

  try {
    const { title, body, type, repo } = claimed;
    const plan = await planned({ title, body, repo, ...(type ? { type } : {}) }, entries, [repo]);
    if (typeof plan === 'string') {
      await settleProposal(db, proposal.id, null);

      return plan;
    }

    await noteTry(db, proposal.id);
    const raw = { title, body, after: 'none', key: `proposal-${proposal.id}`, ...(plan.type?.asked ? { type: plan.type.id } : {}) };
    const created = await createIssueFor(person.session, plan.entry, raw, wake, claimed.triedAt ? new Date(claimed.triedAt) : undefined);
    await settleProposal(db, proposal.id, { id: created.id, ref: refOf(created), url: created.url });

    return null;
  } catch (error) {
    await settleProposal(db, proposal.id, null);

    return `No se pudo crear «${proposal.title}»: ${failureOf(error, `crear «${proposal.title}»`)}`;
  }
}

export async function decideProposals(db: Db, person: Person, asked: { create: string[]; discard: string[] }, wake?: Wake): Promise<Decided> {
  const all = (await proposalsById(db, [...asked.create, ...asked.discard])).filter((p) => can(person.access, p.repo, 'acciones'));
  const errors: string[] = [];
  for (const proposal of all.filter((p) => asked.create.includes(p.id))) {
    const why = await create(db, person, proposal, wake);
    if (why) errors.push(why);
  }
  // Nothing is discarded while one couldn't be created: they decide again with all of them there.
  if (!errors.length) for (const proposal of all.filter((p) => !asked.create.includes(p.id))) await discardProposal(db, proposal.id, person.session.login);
  for (const workspace of new Set(all.map((p) => p.workspaceId))) await tellProposals(db, workspace);

  const now = await proposalsById(
    db,
    all.map((p) => p.id),
  );

  return { proposals: now.map((p) => proposalView(p, person.access)), ...(errors.length ? { error: errors.join(' ') } : {}) };
}
