import { sameCodeMoved } from '@platform/git/product-git.js';
import type { ExternalChange, ReviewDecision } from '@platform/integrations/contract/code.js';

// Whether a change is approved as it is now. An approval is of the code the
// person saw, and hosts keep it when another commit comes (GitHub, unless the
// branch dismisses them): here it counts on the commit it was given on, and
// on another one only if it's that same code moved to a newer base, as when
// ronin rebases it. Any other change asks for it again.

export interface Approval {
  // The host's decision, but an approval of other code asks for the review again.
  decision: ReviewDecision | null;
  // What those who can write say, where the base has no rule and the host
  // decides nothing.
  standing: 'approved' | 'changes_requested' | null;
  // When the latest approval of this code was given.
  at: string | null;
  // It was approved, and not as it is now.
  stale: boolean;
}

type Approved = Pick<ExternalChange, 'reviewDecision' | 'verdicts' | 'headSha' | 'base' | 'state'>;

// The same two commits always say the same once they match.
const matched = new Set<string>();

async function stands(seen: string, change: Approved): Promise<boolean> {
  if (!seen) return false;
  if (seen === change.headSha) return true;
  // Merged or closed, nothing is decided with it anymore.
  if (change.state !== 'open') return false;

  const key = `${seen}:${change.headSha}:${change.base}`;
  if (matched.has(key)) return true;
  if (!(await sameCodeMoved(seen, change.headSha, change.base))) return false;
  matched.add(key);

  return true;
}

export async function approvalOf(change: Approved): Promise<Approval> {
  const asked = change.verdicts.some((v) => v.state === 'changes_requested');
  if (change.reviewDecision === 'changes_requested') return { decision: 'changes_requested', standing: 'changes_requested', at: null, stale: false };

  const approvals = change.verdicts.filter((v) => v.state === 'approved').sort((a, b) => b.at.getTime() - a.at.getTime());
  let at: string | null = null;
  for (const approval of approvals) {
    if (!(await stands(approval.commitSha, change))) continue;
    at = approval.at.toISOString();
    break;
  }

  const decision = change.reviewDecision === 'approved' && !at && change.state === 'open' ? 'review_required' : change.reviewDecision;

  return { decision, standing: asked ? 'changes_requested' : at ? 'approved' : null, at, stale: !at && approvals.length > 0 && change.state === 'open' };
}
