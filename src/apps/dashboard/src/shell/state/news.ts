import type { Snapshot } from '@apps/dashboard/src/api.js';
import { api } from './api.js';
import { itemById, ownerOfPart } from './items.js';
import { changed, queryClient, S, SNAPSHOT_KEY } from './store.js';

// What an agent finished, seen once its item's page is open in a tab in
// sight. An answer isn't: it's read in the chat (context/read-mark.ts).

// Up to when each item was told as seen: a snapshot asked for before that still has its news.
const seen = new Map<string, string>();

export function withoutSeen(snap: Snapshot): Snapshot {
  const old = (item: Snapshot['items'][number]) => item.news && item.news.kind !== 'reply' && item.news.at <= (seen.get(item.id) ?? '');
  if (!snap.items.some(old)) return snap;

  return { ...snap, items: snap.items.map((item) => (old(item) ? { ...item, news: undefined } : item)) };
}

export function seeOpen(): void {
  if (!S.snap || !S.sel || S.login || document.visibilityState === 'hidden') return;

  // A part's page is its issue's too.
  const item = ownerOfPart(S.snap, S.sel) ?? itemById(S.sel);
  if (!item?.news || item.news.at <= (seen.get(item.id) ?? '')) return;

  const { id } = item;
  const { at } = item.news;
  seen.set(id, at);
  api(`/api/items/${encodeURIComponent(id)}/seen`, { method: 'POST', body: JSON.stringify({ at }) }).catch(() => seen.delete(id));
  queryClient.setQueryData(SNAPSHOT_KEY, withoutSeen(S.snap));
  changed();
}
