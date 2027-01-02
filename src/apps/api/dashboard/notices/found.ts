import { install } from '@platform/config/reach.js';
import type { Db } from '@platform/db/db.js';
import type { Notice } from '@platform/notify/push/send.js';
import type { Access } from '@domains/access/types.js';
import { attention } from '@ui/attention.js';
import { pathOf } from '@apps/api/dashboard/chat/attention.js';
import type { Item } from '@apps/api/dashboard/items/list.js';
import { endsOf, type ItemEnds } from '@apps/api/dashboard/items/news.js';
import { askingTeams, reviewsOf } from '@apps/api/dashboard/items/reviews.js';
import { askedOf } from '@apps/api/dashboard/items/team-asks.js';
import { answersFor } from './answers.js';
import type { NoticeKind } from './kinds.js';
import type { World } from './world.js';

// What a person would be told now (#1197). Each one with a key that names
// it and when it happened: told once, and again if it happens again.

export interface Found extends Notice {
  kind: NoticeKind;
  key: string;
  at: string;
}

// The last part of the repository's name, as the sidebar has it, and its number or key.
const placeOf = (item: Pick<Item, 'id' | 'repo'>, number?: number) => {
  const repo = item.repo.split('/').at(-1)!;
  const key = /\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(item.id)?.[1];

  return number !== undefined ? `${repo} #${number}` : `${repo} ${key ?? `#${item.id.split('#').at(-1)}`}`;
};

function blockOf({ item, work, seenAt }: ItemEnds): Found[] {
  if (!work || (work.kind !== 'blocked' && work.kind !== 'failed') || (seenAt && seenAt >= work.at)) return [];
  const blocked = work.kind === 'blocked';

  return [
    {
      kind: 'block',
      key: `block:${item.id}:${work.at}`,
      at: work.at,
      title: `${blocked ? 'Se bloqueó' : 'No se pudo terminar'}: ${item.title}`,
      body: (blocked && (item.block?.questions?.[0]?.text ?? item.block?.reason)) || placeOf(item),
      path: pathOf(item),
      tag: item.id,
      urgent: true,
    },
  ];
}

// Their own work, with its pull request ready for them. Once its checks end, whether or not it was looked at before.
function reviewOf({ item, work }: ItemEnds): Found[] {
  if (work?.kind !== 'done' || !item.pr || !attention({ items: [item], previews: [] }, Date.now()).review.length) return [];
  const approved = item.pr.reviewDecision === 'APPROVED';

  return [
    {
      kind: 'review',
      key: `review:${item.id}:${item.pr.number}:${work.at}${approved ? ':approved' : ''}`,
      at: work.at,
      title: `${approved ? 'Aprobado, falta tu merge' : 'Espera tu review'}: ${item.title}`,
      body: `${placeOf(item, item.pr.number)}${item.pr.checks.length ? ' · checks en verde' : ''}`,
      path: `${pathOf(item)}?tab=pr`,
      tag: item.id,
    },
  ];
}

// A preview that didn't come up, or that's up: one that was taken down since says nothing.
function previewsOf({ item, previews, seenAt }: ItemEnds): Found[] {
  const last = previews.reduce<(typeof previews)[number] | null>((a, b) => (a && a.at >= b.at ? a : b), null);
  if (!last || (seenAt && seenAt >= last.at) || (last.kind === 'done' && !item.preview)) return [];

  return [
    {
      kind: 'preview',
      key: `preview:${item.id}:${last.at}`,
      at: last.at,
      title: `${last.kind === 'failed' ? 'La preview no se pudo levantar' : 'Preview lista'}: ${item.title}`,
      body: placeOf(item, item.pr?.number),
      path: pathOf(item),
      tag: `preview:${item.id}`,
    },
  ];
}

// The reviews someone asked them for.
function asksOf(login: string, { github, reviews }: World): Found[] {
  if (!reviews) return [];
  const reads = github.map((gh) => ({ repo: gh.repo, prs: gh.prs }));
  const { asked } = reviewsOf(login, reads, Date.now(), askedOf(login, askingTeams(reads)));

  return asked.map((pr) => ({
    kind: 'review' as const,
    key: `asked:${pr.id}:${pr.since}`,
    at: new Date(pr.since).toISOString(),
    title: `Te pidieron una review: ${pr.title}`,
    body: `${placeOf(pr, pr.number)} · de ${pr.author}`,
    path: `/${pr.repo}/pull/${pr.number}`,
    tag: pr.id,
  }));
}

export async function foundFor(db: Db, login: string, access: Access, world: World): Promise<Found[]> {
  const [ends, answers] = await Promise.all([
    endsOf(db, { ...world, login, onePerson: install().people === 'one' }),
    answersFor(db, login, access, world.items),
  ]);

  return [...ends.flatMap((one) => [...blockOf(one), ...reviewOf(one), ...previewsOf(one)]), ...asksOf(login, world), ...answers];
}
