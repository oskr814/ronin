import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';

// Which of the cards one message left go together (#1673): an action asked
// for on several items is one card. On the server each is its own, with its
// commit and how it ended. What that card says is in together-says.ts, which
// comes with it (TogetherCard.tsx) and not with the dashboard.

// The actions that may be asked for on several items.
const MANY = [
  'approve',
  'request-changes',
  'merge',
  'auto-merge-on',
  'auto-merge-off',
  'reply-comment',
  'resolve-conflicts',
  'rerun-checks',
  'internal-review',
  'close-pr',
  'assign',
  'spec',
  'approve-spec',
  'retry-spec',
  'spike',
  'prototype',
  'unblock',
  'pause-work',
  'resume-work',
  'cancel-run',
  'finish-work',
  'discard-work',
  'close-issue',
] as const;

export type ManyAction = (typeof MANY)[number];

const isMany = (action: string): action is ManyAction => (MANY as readonly string[]).includes(action);

// The item a card is done on; '' for the page's own, which it doesn't name.
export const targetOf = (card: ChatActionView): string => card.on ?? card.item?.id ?? '';

// What's held, asks for something or waits for one click of its own stays a card.
const joins = (card: ChatActionView) =>
  isMany(card.action) &&
  card.after !== null &&
  card.status !== 'held' &&
  !card.fields &&
  !card.findings &&
  !card.other &&
  (card.status !== 'pending' || Boolean(card.theirs));

export const targets = (cards: ChatActionView[]) => new Set(cards.map(targetOf));
const sameOnes = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((one) => b.has(one));

// The cards one message left, in the order each thing was asked first: those
// of an action on several items go together, and two actions on the same ones too.
export function gather(cards: ChatActionView[]): ChatActionView[][] {
  const groups: Array<{ key: string; cards: ChatActionView[] }> = [];
  for (const card of cards) {
    // What waits for a confirmation isn't mixed with what's done at once.
    const key = joins(card) ? `${card.action} ${card.theirs ? 'theirs' : ''} ${card.askedBy}` : `card ${card.id}`;
    const group = groups.find((g) => g.key === key);
    if (group) group.cards.push(card);
    else groups.push({ key, cards: [card] });
  }

  const out: ChatActionView[][] = [];
  for (const { cards: these } of groups) {
    const on = targets(these);
    if (on.size < 2) {
      out.push(...these.map((card) => [card]));
      continue;
    }

    const same = these[0]!.theirs ? undefined : out.find((g) => !g[0]!.theirs && g[0]!.askedBy === these[0]!.askedBy && sameOnes(targets(g), on));
    if (same) same.push(...these);
    else out.push([...these]);
  }

  return out;
}
