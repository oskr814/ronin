import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query';
import type { ItemRun, ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { api } from '@apps/dashboard/src/shell/state.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';

interface Page {
  runs: ItemRun[];
  more: boolean;
}

// The item's runs from before the last 14 days, a page at a time: read only
// when they're asked for, and kept while the page is open, for a transcript
// to stay on its run.
const olderQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: ['item', id, 'older-runs'],
    queryFn: async ({ pageParam }) => api<Page>(`/api/items/${encodeURIComponent(id)}/older-runs${pageParam ? `?after=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (page) => (page.more ? page.runs.at(-1)?.runId : undefined),
    enabled: false,
    gcTime: Infinity,
  });

// The runs Corridas lists: the item's, then the older ones read so far.
export function useAllRuns(v: ItemView) {
  const older = useInfiniteQuery(olderQuery(v.item.id));
  const recent = runsOf(v);
  const known = new Set(recent.map((run) => run.runId));
  const read = older.data?.pages.flatMap((page) => page.runs) ?? [];

  return { runs: [...recent, ...read.filter((run) => !known.has(run.runId))], older };
}
