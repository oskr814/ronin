import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { activeCode, statusOf } from '@domains/model/repo-code.js';
import { setAutoMergeFlag } from '../model/pr-flags.js';
import type { PullRequestStatus } from '../model/types.js';
import { approvedHere, getOwnApprovals, type OwnApproval } from '@platform/state/local-state.js';

// The auto-merge of the host itself (#1667): GitHub's, turned on in the name
// of whoever asks for it, and done by GitHub. It's the one for every pull
// request but a slice of ronin's, which keeps ronin's own (auto-merge.ts):
// that one also waits for the internal review and the stack.

export interface NativeAnswer {
  reply: string;
  refused: boolean;
}

// Why it isn't turned on, null when it can be. The host merges by the
// base's rules alone: where they don't ask for an approval, or don't drop
// one given before the last commits, it would merge code nobody approved,
// which ronin never does.
export function nativeRefusal(
  pr: Pick<PullRequestStatus, 'number' | 'state' | 'reviewDecision' | 'standing' | 'staleApproval' | 'baseRefName' | 'headRefOid'>,
  conflicting: boolean,
  own: Record<string, OwnApproval> = {},
): string | null {
  if (pr.state !== 'OPEN') return 'ya no está abierto.';
  if (conflicting) return `tiene conflictos con \`${pr.baseRefName}\`. Cuando se resuelvan, se puede volver a pedir.`;
  if (approvedHere(own, pr)) return null;
  if (pr.staleApproval)
    return 'llegaron commits después de la aprobación, y GitHub lo mergearía con la de antes. Cuando se apruebe de nuevo, se puede volver a pedir.';
  if (pr.reviewDecision === '' && pr.standing !== 'APPROVED')
    return `\`${pr.baseRefName}\` no exige una aprobación, y GitHub lo mergearía sin ella. Cuando esté aprobado, se puede volver a pedir.`;

  return null;
}

// Turned on as `as`. What the host refuses (the repository doesn't allow it,
// there's nothing to wait for) comes as its error, with what to do.
export async function turnOnNativeAutoMerge(prNumber: number, as: IdentityRef): Promise<NativeAnswer> {
  const repo = await activeCode();
  const ref = repo.change(prNumber);
  const change = await repo.code.getChange(ref);
  const refusal = nativeRefusal(await statusOf(repo, change), change.mergeable === false, await getOwnApprovals());
  if (refusal) return { reply: `No se activó el auto-merge: ${refusal}`, refused: true };

  await repo.code.setAutoMerge!(ref, as);
  // One it had of ronin's would merge it too, by other rules.
  await setAutoMergeFlag(getDb(), activeRepo().productRepo, prNumber, false, null);

  return { reply: 'Auto-merge de GitHub activado: se mergea cuando cumpla las reglas de la rama.', refused: false };
}

// Off, when the host has it on: whoever turned it on there.
export async function turnOffNativeAutoMerge(prNumber: number): Promise<void> {
  const repo = await activeCode();
  if (!repo.code.setAutoMerge) return;

  const ref = repo.change(prNumber);
  const change: ExternalChange = await repo.code.getChange(ref);
  if (change.autoMerge) await repo.code.setAutoMerge(ref, null);
}
