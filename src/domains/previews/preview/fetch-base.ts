import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';

// A preview asks origin for its base in three places (its workshop, its
// manifest, what its data is written from), and each asks for a second or
// more. What was just brought serves the ones after it.

const FRESH_MS = 60_000;
const broughtAt = new Map<string, number>();

const keyOf = (branch: string) => `${activeRepo().productRepoPath} ${branch}`;
const ALL = '*';

// Everything origin has was just brought (workshopClone).
export function noteFetched(now = Date.now()): void {
  broughtAt.set(keyOf(ALL), now);
}

export async function fetchBase(base: string, now = Date.now()): Promise<void> {
  const last = Math.max(broughtAt.get(keyOf(ALL)) ?? 0, broughtAt.get(keyOf(base)) ?? 0);
  if (now - last < FRESH_MS) return;

  await host().exec('git', ['fetch', 'origin', base], { cwd: activeRepo().productRepoPath });
  broughtAt.set(keyOf(base), now);
}
