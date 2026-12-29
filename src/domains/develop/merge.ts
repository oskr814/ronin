import { activeRepo } from '@platform/agents/repo-context.js';
import { DomainError } from '@platform/errors.js';
import type { MergeHold } from '@platform/integrations/contract/code.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { log } from '@platform/logger.js';
import { approvedHere, forgetOwnApproval, getInternalReviews, getOwnApprovals } from '@platform/state/local-state.js';
import { mergeApprovedPr, openPrs, readPrStatus } from '@domains/model/repo-code.js';
import { autoMergeBlockers, headIndex, rootBranchName, type AutoMergeCandidate } from './auto-merge.js';

// Merging a pull request because a person asked for it (#1081), from its
// page or the chat: now and with their account, once it has all that
// auto-merge waits for (auto-merge.ts).

export interface MergeReadiness {
  ready: boolean;
  // What's missing, as the person reads it; null when it's ready.
  why: string | null;
}

// It can't be merged now: a 409, like any action its page no longer offers.
export class MergeError extends DomainError {
  constructor(message: string) {
    super(message, { status: 409 });
  }
}

// `heads`: every open PR's head branch → its number (headIndex). The base's
// other rules (conversations to resolve, a branch to bring up to date) are
// the host's to judge: it only says that one holds it (`held`). An approval
// given in ronin merges over them where the repo says so (mergeAsAdmin).
// An internal review that failed doesn't hold it: the person merging sees it
// didn't run.
export async function mergeReadiness(candidate: AutoMergeCandidate, heads: Map<string, number>): Promise<MergeReadiness> {
  const [{ reviewed, failed }, own] = await Promise.all([getInternalReviews(), getOwnApprovals()]);
  const { disable, waits } = autoMergeBlockers(candidate, heads, reviewed, failed, own, rootBranchName());
  if (disable) return { ready: false, why: plain(`El pull request ${disable}.`) };
  if (waits.length > 0) return { ready: false, why: plain(`Todavía no se puede mergear. Falta: ${waits.join(', ')}.`) };

  const over = activeRepo().mergeAsAdmin === true && approvedHere(own, candidate.status);
  if (candidate.status.held && !over) return { ready: false, why: HELD[candidate.status.held](candidate.status.baseRefName) };

  return { ready: true, why: null };
}

const HELD: Record<MergeHold, (base: string) => string> = {
  rules: (base) => `Todavía no se puede mergear: las reglas de la rama ${base} no lo dejan.`,
  behind: (base) => `Todavía no se puede mergear: la rama tiene que estar al día con ${base}.`,
};

// auto-merge's reasons go in a comment, with Markdown; these, on a button's error.
const plain = (text: string) => text.replaceAll('`', '');

// The merge, with everything read again: the page's list is made from what
// was last read. `seenSha`: the head the person looked at.
export async function mergeAsPerson(prNumber: number, as: IdentityRef, seenSha: string): Promise<void> {
  const open = await openPrs();
  const found = open.find((c) => c.status.number === prNumber);
  if (!found) throw new MergeError('El pull request ya no está abierto.');
  if (found.status.headRefOid !== seenSha) throw new MergeError('El pull request tiene commits nuevos. Revísalos antes de mergear.');

  const { ready, why } = await mergeReadiness(withStandingReviews(found), headIndex(open));
  if (!ready) throw new MergeError(why ?? 'Todavía no se puede mergear.');

  const here = (await getOwnApprovals())[prNumber];
  try {
    await mergeApprovedPr(prNumber, { as, sha: seenSha, ...(here ? { here, admin: activeRepo().mergeAsAdmin === true } : {}) });
  } catch (error) {
    // Merged, and what failed came after: the ones stacked on it, which the
    // work's own pass moves too.
    const merged = await readPrStatus(prNumber).then(
      (pr) => pr.state === 'MERGED',
      () => false,
    );
    if (!merged) throw error;
    log.error(`pull request #${prNumber}: mergeado, pero no se pudieron mover los que dependían de él`, error);
  }

  if (here) await forgetOwnApproval(prNumber).catch((error) => log.error(`pull request #${prNumber}: no se pudo olvidar su aprobación`, error));
}

// Where the base has no rule about reviews the host gives no decision: the
// approval is in the reviews. Auto-merge doesn't count it (docs/DESIGN.md §13).
function withStandingReviews(candidate: AutoMergeCandidate): AutoMergeCandidate {
  if (candidate.status.reviewDecision !== '') return candidate;

  return { ...candidate, status: { ...candidate.status, reviewDecision: candidate.status.standing ?? '' } };
}
