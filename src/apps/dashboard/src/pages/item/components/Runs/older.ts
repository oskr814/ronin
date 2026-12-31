import { useQuery } from '@tanstack/react-query';
import type { ItemRun, ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { api } from '@apps/dashboard/src/shell/state.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';

// The item's runs from before the last 14 days: read only when they're asked
// for, and kept while the page is open, for a transcript to stay on its run.
const olderQuery = (id: string) => ({
  queryKey: ['item', id, 'older-runs'],
  queryFn: async () => (await api<{ runs: ItemRun[] }>(`/api/items/${encodeURIComponent(id)}/older-runs`)).runs,
  enabled: false,
  gcTime: Infinity,
});

// The runs Corridas lists: the item's, then the older ones once read.
export function useAllRuns(v: ItemView) {
  const older = useQuery(olderQuery(v.item.id));
  const recent = runsOf(v);
  const known = new Set(recent.map((run) => run.runId));

  return { runs: [...recent, ...(older.data ?? []).filter((run) => !known.has(run.runId))], older };
}
