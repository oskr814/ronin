import { getDb } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { addReviewDecision, patchDetails } from './detail.js';
import { patchGithub } from './github.js';
import { askedAgain, withReviewers, type ReviewersChange } from './reviewers.js';
import { reviewAskedAgain, reviewersMoved, reviewSent } from './reviews.js';
import type { Discussion, OpenPr, PrReview } from './types.js';

// What a person does from the dashboard is shown before the integration
// answers (#1293): what's kept of the repository and of the item's pages
// takes the change first, for everyone looking at it, then it's written. If
// the integration refuses, what was there comes back and the person is told
// why; if it takes it, the read that follows confirms it.
//
// Merging and approving don't go through the outbox (its operations.ts says
// why): they're the person's, with their identity, right then.

export interface Shown {
  pr?:
    | { number: number; as: 'merged' | 'closed' | 'approved' | 'changes-requested' | 'asked-again' | 'draft' | 'ready' }
    | { number: number; as: 'reviewers'; change: ReviewersChange };
  issue?: { number: number; as: 'completed' | 'not_planned' };
  by: string;
}

const REVIEWED = { approved: 'APPROVED', 'changes-requested': 'CHANGES_REQUESTED' } as const;
const ENDED = { merged: 'MERGED', closed: 'CLOSED' } as const;

function shownPr(pr: Discussion, done: NonNullable<Shown['pr']>, by: string): Discussion {
  if (done.as === 'reviewers') return withReviewers(pr, done.change);

  const { as } = done;
  if (as === 'draft' || as === 'ready') return { ...pr, isDraft: as === 'draft' };
  if (as === 'asked-again') return askedAgain(pr, by);

  return as === 'merged' || as === 'closed' ? { ...pr, state: ENDED[as] } : addReviewDecision(pr, by, REVIEWED[as]);
}

// Puts it in what's kept; returns how to take it back.
function show(repo: string, { pr, issue, by }: Shown): () => void {
  const undo: Array<() => void> = [];
  if (pr) {
    undo.push(patchDetails(repo, pr.number, (d) => (d.pr?.number === pr.number ? { ...d, pr: shownPr(d.pr, pr, by) } : d)));
    undo.push(
      patchGithub(repo, (gh) => {
        const at = new Date().toISOString();
        const reviewed = (p: OpenPr, change: (review: PrReview) => PrReview): OpenPr => (p.review ? { ...p, review: change(p.review) } : p);
        if (pr.as === 'reviewers')
          return { ...gh, prs: gh.prs.map((p) => (p.number === pr.number ? reviewed(p, (review) => reviewersMoved(review, pr.change, at)) : p)) };
        // The integration's verdict stays until they review it again.
        if (pr.as === 'asked-again')
          return { ...gh, prs: gh.prs.map((p) => (p.number === pr.number ? reviewed(p, (review) => reviewAskedAgain(review, by, at)) : p)) };
        if (pr.as === 'draft' || pr.as === 'ready') {
          const isDraft = pr.as === 'draft';
          return { ...gh, prs: gh.prs.map((p) => (p.number === pr.number ? { ...p, isDraft } : p)) };
        }
        if (pr.as !== 'merged' && pr.as !== 'closed') {
          const reviewDecision = REVIEWED[pr.as];
          const state = pr.as === 'approved' ? 'approved' : 'changes';
          return {
            ...gh,
            prs: gh.prs.map((p) =>
              p.number === pr.number
                ? { ...reviewed(p, (review) => reviewSent(review, by, state, at, p.headRefOid)), reviewDecision, staleApproval: false }
                : p,
            ),
          };
        }
        return { ...gh, prs: gh.prs.filter((p) => p.number !== pr.number), closed: { ...gh.closed, [pr.number]: pr.as } };
      }),
    );
  }
  if (issue) {
    const stateReason = issue.as === 'completed' ? 'COMPLETED' : 'NOT_PLANNED';
    undo.push(patchDetails(repo, issue.number, (d) => (d.issue?.number === issue.number ? { ...d, issue: { ...d.issue, state: 'CLOSED', stateReason } } : d)));
    undo.push(
      patchGithub(repo, (gh) => ({
        ...gh,
        openIssues: gh.openIssues.filter((i) => i.number !== issue.number),
        closed: { ...gh.closed, [issue.number]: issue.as },
      })),
    );
  }

  return () => undo.reverse().forEach((back) => back());
}

export async function optimistically<T>(repo: string, shown: Shown | null, write: () => Promise<T>): Promise<T> {
  if (!shown) return write();

  const back = show(repo, shown);
  const tell = () => publishQuietly(getDb(), { type: 'page', repo, list: true });
  tell();
  try {
    return await write();
  } catch (error) {
    back();
    tell();
    throw error;
  }
}
