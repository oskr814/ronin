import { install } from '@platform/config/reach.js';
import type { Db } from '@platform/db/db.js';
import type { Notice } from '@platform/notify/push/send.js';
import type { Access } from '@domains/access/types.js';
import { attention } from '@ui/attention.js';
import { pathOf } from '@apps/api/dashboard/chat/attention.js';
import { endsOf, type ItemEnds } from '@apps/api/dashboard/items/news.js';
import { askingTeams, reviewsOf } from '@apps/api/dashboard/items/reviews.js';
import { askedOf } from '@apps/api/dashboard/items/team-asks.js';
import { answersFor } from './answers.js';
import { blockText, placeOf } from './text.js';
import { meetingsOf, othersOf, requestsOf } from './team.js';
import type { NoticeKind } from './kinds.js';
import type { World } from './world.js';

// What a person would be told now (#1197). Each one with a key that names
// it and when it happened: told once, and again if it happens again.

export interface Found extends Notice {
  kind: NoticeKind;
  key: string;
  at: string;
  // Of the team's: the repository, which they may leave out.
  repo?: string;
  // When they asked for it, if they're waiting.
  asked?: string;
  // A block already goes by email to who gets the repository's.
  blocked?: string;
}

function blockOf({ item, work, seenAt }: ItemEnds): Found[] {
  if (!work || (work.kind !== 'blocked' && work.kind !== 'failed') || (seenAt && seenAt >= work.at)) return [];
  const blocked = work.kind === 'blocked';

  return [
    {
      kind: 'block',
      key: `block:${item.id}:${work.at}`,
      at: work.at,
      title: `${blocked ? 'Se bloqueó' : 'No se pudo terminar'}: ${item.title}`,
      body: blocked ? blockText(item) : placeOf(item),
      path: pathOf(item),
      tag: item.id,
      urgent: true,
      ...(blocked ? { blocked: item.repo } : {}),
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
      asked: last.asked,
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

// `wants`: the team's are looked for only when they're wanted.
export async function foundFor(db: Db, login: string, access: Access, world: World, wants: (kind: NoticeKind) => boolean): Promise<Found[]> {
  const [ends, answers, requests, meetings] = await Promise.all([
    endsOf(db, { ...world, login, onePerson: install().people === 'one' }),
    answersFor(db, login, access, world.items),
    wants('request') ? world.requests().then((list) => requestsOf(access, list)) : [],
    wants('meeting') ? world.meetings().then((list) => meetingsOf(access, list)) : [],
  ]);

  return [
    ...ends.flatMap((one) => [...blockOf(one), ...reviewOf(one), ...previewsOf(one)]),
    ...asksOf(login, world),
    ...answers,
    ...(wants('others') ? othersOf(ends) : []),
    ...requests,
    ...meetings,
  ];
}
