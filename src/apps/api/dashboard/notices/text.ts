import type { Item } from '@apps/api/dashboard/items/list.js';

// The last part of the repository's name, as the sidebar has it.
export const shortRepo = (repo: string) => repo.split('/').at(-1)!;

// With its number or key.
export function placeOf(item: Pick<Item, 'id' | 'repo'>, number?: number): string {
  const repo = shortRepo(item.repo);
  const key = /\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(item.id)?.[1];

  return number !== undefined ? `${repo} #${number}` : `${repo} ${key ?? `#${item.id.split('#').at(-1)}`}`;
}

// What it needs to go on.
export const blockText = (item: Item) => item.block?.questions?.[0]?.text ?? item.block?.reason ?? placeOf(item);
