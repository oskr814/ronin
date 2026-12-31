import type { Access } from '@domains/access/types.js';
import { visibleRepos } from '@domains/access/visible.js';
import { itemKey, olderRuns, workRunKey, type OlderPage } from '@platform/agents/runs.js';
import { getDb } from '@platform/db/db.js';
import { repoGithub } from './github.js';
import { partOf, runsOfItem } from './item-runs.js';
import { itemRunKeys } from './list.js';
import { workRef } from './service.js';
import { closedWork } from './works.js';

const PAGE = 20;

// A page of an item's runs from before the ones its page lists: the index keeps them
// when their files are gone. `after`: the last
// run of the page before. Null for an item the person doesn't see.
export async function olderRunsOf(access: Access, id: string, after?: string): Promise<OlderPage | null> {
  const repos = await visibleRepos(access);
  // A release's entry in Novedades is its repo, task and label (itemKey).
  const named = repos.find(({ productRepo }) => id.startsWith(`${productRepo}#`) || id.startsWith(`${productRepo}:`));
  const entry = named ?? (await workRef(access, id))?.entry;
  if (!entry) return null;

  const repo = entry.productRepo;
  const gh = await repoGithub(entry);
  const part = partOf(gh, id);
  const own = new Set(itemRunKeys(id, gh));
  if (part && part.slice.prNumber !== null) own.add(`${repo}#${part.slice.prNumber}`);
  // A work that ended isn't in what was read of the repo, and most of the old ones did.
  const closed = await closedWork(getDb(), id, [repo]);
  if (closed) own.add(workRunKey(closed.workId));
  if (closed?.pr !== undefined) own.add(`${repo}#${closed.pr}`);

  return olderRuns({
    repo,
    keys: [...own, ...(part ? itemRunKeys(part.work.id, gh) : [])],
    keep: (runs) => {
      const listed = new Set(runsOfItem(runs, id, gh));

      return runs.filter((run) => listed.has(run) || own.has(itemKey(run)));
    },
    after,
    size: PAGE,
  });
}
