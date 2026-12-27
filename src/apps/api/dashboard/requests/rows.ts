import { getDb } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { RunSummary } from '@platform/agents/runs.js';
import { can } from '@domains/access/team.js';
import type { Access, PortalUser } from '@domains/access/types.js';
import { requestRow, withTeamPr } from '@domains/portal/board.js';
import { decidableBig, specGoingOn } from '@domains/portal/dev-decision.js';
import { requestWorkChanges } from '@domains/portal/tracker.js';
import type { PortalRequest } from '@domains/portal/types.js';

// The portal's requests as the team lists them: the page of Pedidos and the
// sidebar's count read the same rows.

// With another tracker (#501), the PR ronin opened for a request's work,
// as the model has it, when the request doesn't keep one (a big one's):
// read on every visit, as withTeamPr.
export async function withWorkPrs(requests: PortalRequest[]): Promise<PortalRequest[]> {
  const asked = requests.filter((r) => r.work && !r.pr).map((r) => ({ work: r.work!, repo: r.repo }));
  if (!asked.length) return requests;

  const prs = await requestWorkChanges(getDb(), asked);

  return requests.map((r) => (r.work && !r.pr && prs.has(r.work.id) ? { ...r, pr: prs.get(r.work.id)! } : r));
}

// Whether whoever looks at it has something to do on it (#1467): decide it,
// or read what the person answered. A big one whose spec is being talked
// over is already decided. What waits for a review is the PR's to say.
export async function teamTurn(access: Access, r: PortalRequest): Promise<boolean> {
  if (!can(access, r.repo, 'acciones')) return false;
  if (r.personReplied || r.status === 'awaiting-dev') return true;

  return decidableBig(r) && !(await specGoingOn(r));
}

export async function teamRows(
  access: Access,
  given: PortalRequest[],
  read: {
    users: Map<string, PortalUser>;
    entries: RepoEntry[];
    runs: RunSummary[];
    prIssue: (repo: string) => Record<number, number> | undefined;
  },
) {
  const requests = (await withWorkPrs(given)).map((r) => withTeamPr(r, read.prIssue(r.repo)));

  return Promise.all(requests.map(async (r) => ({ ...requestRow(r, read.users.get(r.userId), read.entries, read.runs), turn: await teamTurn(access, r) })));
}
