import { itemById } from './items.js';
import { type Item, S } from './store.js';

// What the page had open when it loads again for a new version (#1499): its
// tabs and the workspace's conversation, which aren't in the address. Read
// once, by the page that comes after it.

const KEY = 'ronin-kept';

interface Kept {
  open: Item[];
  pinned: string[];
  conversation: string | null;
}

export function keepOpen(): void {
  const kept: Kept = { open: S.open.flatMap((id) => itemById(id) ?? []), pinned: S.pinned, conversation: S.chat.conversation };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Without storage it opens as with F5.
  }
}

export function restoreOpen(): void {
  let kept: Kept | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEY);
  } catch {
    // Not readable: as with F5.
  }
  if (!kept) return;

  for (const item of kept.open) if (!itemById(item.id)) S.extra[item.id] = item;
  S.open = kept.open.map((item) => item.id);
  S.pinned = kept.pinned;
  S.chat.conversation = kept.conversation;
}
