import { chooseCommit } from '@apps/dashboard/src/pages/item/files/commits.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { showDoc } from '@apps/dashboard/src/shell/state.js';
import type { ShellActions } from '@apps/dashboard/src/shell/hooks.js';
import type { AskedReview } from './model.js';

// Going from one review to the next: the ones asked of the person, but for
// the one they're on, the one that has waited the longest first.

export const othersAsked = (snap: Pick<Snapshot, 'reviews'> | null | undefined, id: string): AskedReview[] =>
  (snap?.reviews?.asked ?? []).filter((r) => r.id !== id);

// Asked again with other commits: Archivos, on what came since their review.
export function openAsked(shell: Pick<ShellActions, 'openItem'>, r: AskedReview): void {
  if (r.moved) {
    chooseCommit(r.id, r.moved, null);
    showDoc(r.id, 'files');
  }

  shell.openItem(r.id);
}

// What the toast of a review sent adds: « Te quedan 2 reviews.»
export function leftText(snap: Pick<Snapshot, 'reviews'> | null | undefined, id: string): string {
  const left = othersAsked(snap, id).length;
  if (!left) return '';

  return left === 1 ? ' Te queda 1 review.' : ` Te quedan ${left} reviews.`;
}
