import { activeRepo } from '@platform/agents/repo-context.js';
import { autoMergeOn, install } from '@platform/config/reach.js';
import type { Actor } from '@platform/integrations/contract/common.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { sweepAutoMerge, sweepOwnApproved } from './auto-merge.js';

// Whether there's auto-merge with the account ronin works with in a repo
// (#1393): in a personal installation it's each workspace's, the dev's token
// or an App or an account of ronin's. With the dev's own there's none: the
// host doesn't let them approve their own pull requests, which is what it
// waits for. Nor is there while it's off (Ajustes → General → Experimental).
export function hasAutoMerge(actor: Pick<Actor, 'distinctActor'>): boolean {
  return autoMergeOn() && (!install().ownAccount || actor.distinctActor);
}

// What the tick merges in the active repo: the pull requests with auto-merge
// on or, with the dev's own account, only what they approved in ronin (#658).
export async function sweepMerges(): Promise<boolean> {
  if (install().ownAccount) {
    const { code } = await codeOf(activeRepo().productRepo);
    // Also with another account: what was approved in ronin before changing to it.
    const merged = await sweepOwnApproved();
    if (!hasAutoMerge(code.actor)) return merged;

    return (await sweepAutoMerge()) || merged;
  }

  return sweepAutoMerge();
}
