import { describe, expect, it } from 'vitest';
import type { ListedChange } from '@platform/integrations/contract/code-content.js';
import { prReviewOf, reviewAfter, reviewAskedAgain, reviewersMoved, reviewSent, reviewsOf, askingTeams } from '../reviews.js';
import { withSince } from '../reviewers.js';
import type { OpenPr, PrReview, Reviewer } from '../types.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const REPO = 'northwind/shoppingcart';
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function pr(number: number, review: Partial<PrReview> = {}, over: Partial<OpenPr> = {}): OpenPr {
  return {
    number,
    title: `Cambio ${number}`,
    url: '',
    author: 'beto',
    isDraft: false,
    headRefName: `rama-${number}`,
    baseRefName: 'main',
    reviewDecision: '',
    checks: [],
    review: { createdAt: ago(10), files: 2, asked: [], said: [], ...review },
    ...over,
  };
}

const read = (prs: OpenPr[], login = 'ana') => reviewsOf(login, [{ repo: REPO, prs }], NOW);

describe('the reviews asked of someone', () => {
  it('lists them whoever opened the pull request, the longest waiting first', () => {
    const prs = [
      pr(1, { asked: [{ name: 'Ana', at: ago(1) }] }),
      pr(2, { asked: [{ name: 'ana', at: ago(3) }] }),
      pr(3, { asked: [{ name: 'luis', at: ago(4) }] }),
      pr(4, { asked: [{ name: 'ana', at: ago(5) }] }, { isDraft: true }),
    ];

    const { asked } = read(prs);

    expect(asked.map((r) => r.id)).toEqual([`${REPO}#2`, `${REPO}#1`]);
    expect(asked[0]).toMatchObject({ author: 'beto', files: 2, since: ago(3) });
  });

  it('has the ones asked of a team they are in, but for their own', () => {
    const team = { asked: [{ name: null, at: ago(2) }] };
    const reads = [
      { repo: REPO, prs: [pr(1, team), pr(2, team, { author: 'ana' }), pr(3, team), pr(4, { asked: [{ name: 'ana', at: ago(1) }, ...team.asked] })] },
    ];
    const waiting = new Set([1, 2, 4].map((n) => `${REPO}#${n}`.toLowerCase()));

    const { asked } = reviewsOf('ana', reads, NOW, waiting);

    expect(asked.map((r) => [r.number, r.team])).toEqual([
      [1, true],
      [4, undefined],
    ]);
    expect(askingTeams([...reads, { repo: 'northwind/notas', prs: [pr(5)] }])).toEqual([REPO]);
  });

  it('says it was asked again, and counts from when it opened if it does not know when', () => {
    const { asked } = read([pr(1, { asked: [{ name: 'ana', at: null }], said: [{ name: 'ana', state: 'changes', at: ago(5) }] })]);

    expect(asked).toEqual([expect.objectContaining({ again: true, since: ago(10) })]);
  });
});

describe('whom their own wait for', () => {
  const own = (review: Partial<PrReview>, over: Partial<OpenPr> = {}) => read([pr(1, review, { author: 'ana', ...over })]).own[0];

  it('waits for whoever was asked, a team too', () => {
    const waiting = own({
      asked: [
        { name: 'luis', at: ago(1) },
        { name: null, at: ago(2) },
      ],
    });

    expect(waiting).toMatchObject({ state: 'waiting', who: ['luis'], team: true, since: ago(2) });
  });

  it('has changes to make until whoever asked for them is asked again', () => {
    const said: PrReview['said'] = [{ name: 'luis', state: 'changes', at: ago(1) }];

    const changes = own({ said, asked: [{ name: 'carla', at: ago(2) }] });
    const again = own({ said, asked: [{ name: 'luis', at: ago(0) }] });

    expect(changes).toMatchObject({ state: 'changes', who: ['luis'], since: ago(1) });
    expect(again).toMatchObject({ state: 'waiting', who: ['luis'] });
  });

  it('is approved as the rules say, and unasked when nobody was', () => {
    const said: PrReview['said'] = [{ name: 'luis', state: 'approved', at: ago(1) }];

    const oneMore = own({ said, asked: [{ name: 'carla', at: ago(2) }] }, { reviewDecision: 'REVIEW_REQUIRED' });
    const approved = own({ said, asked: [{ name: 'carla', at: ago(2) }] }, { reviewDecision: 'APPROVED' });
    const unasked = own({});

    expect(oneMore).toMatchObject({ state: 'waiting', who: ['carla'] });
    expect(approved).toMatchObject({ state: 'approved', who: ['luis'] });
    expect(unasked).toMatchObject({ state: 'unasked', who: [] });
  });
});

describe('commits since a review', () => {
  const said = (state: 'changes' | 'commented', sha: string, name = 'luis'): PrReview['said'] => [{ name, state, at: ago(1), sha }];

  it('says whether their own moved since the changes were asked for', () => {
    const own = (sha: string) => read([pr(1, { said: said('changes', sha) }, { author: 'ana', headRefOid: 'nuevo' })]).own[0];

    expect(own('viejo')).toMatchObject({ state: 'changes', moved: true });
    expect(own('nuevo')).toMatchObject({ state: 'changes', moved: false });
  });

  it('says it to who was asked again too', () => {
    const asked = (sha: string) =>
      read([pr(1, { asked: [{ name: 'ana', at: ago(0) }], said: said('commented', sha, 'ana') }, { headRefOid: 'nuevo' })]).asked[0];

    expect(asked('viejo')).toMatchObject({ again: true, moved: 'viejo..nuevo' });
    expect(asked('nuevo')?.moved).toBeUndefined();
  });
});

describe('what was just done, before it is read again', () => {
  const changes: PrReview['said'] = [{ name: 'luis', state: 'changes', at: ago(1), sha: 'a' }];

  it('waits for whoever was asked again, once', () => {
    const { review } = pr(1, { said: changes });

    const once = reviewAskedAgain(review!, 'ana', ago(0));
    const twice = reviewAskedAgain(once, 'ana', ago(0));

    expect(once.asked).toEqual([{ name: 'luis', at: ago(0) }]);
    expect(twice.asked).toHaveLength(1);
    expect(read([pr(1, once, { author: 'ana' })]).own[0]).toMatchObject({ state: 'waiting', who: ['luis'] });
  });

  it('waits for others, and not for whom it was taken from', () => {
    const { review } = pr(1, {
      asked: [
        { name: 'luis', at: ago(2) },
        { name: null, at: null },
      ],
    });

    const { asked } = reviewersMoved(review!, { ask: ['carla', 'luis'], drop: ['LUIS'] }, ago(0));
    const same = reviewersMoved(review!, { ask: ['Luis'], drop: [] }, ago(0));

    expect(asked).toEqual([
      { name: null, at: null },
      { name: 'carla', at: ago(0) },
      { name: 'luis', at: ago(0) },
    ]);
    expect(same.asked).toEqual(review!.asked);
  });

  it('takes a review off who sent it', () => {
    const { review } = pr(1, {
      asked: [
        { name: 'ana', at: ago(2) },
        { name: null, at: null },
      ],
    });

    const sent = reviewSent(review!, 'Ana', 'approved', ago(0), 'b');

    expect(sent.asked).toEqual([{ name: null, at: null }]);
    expect(sent.said).toEqual([{ name: 'Ana', state: 'approved', at: ago(0), sha: 'b' }]);
    expect(read([pr(1, sent)]).asked).toEqual([]);
  });
});

describe('an approval of their own', () => {
  const said: PrReview['said'] = [{ name: 'luis', state: 'approved', at: ago(1) }];
  const own = (over: Partial<OpenPr>) => read([pr(1, { said }, { author: 'ana', ...over })]);

  it('does not count once it got other code', () => {
    const { own: rows, repos } = own({ staleApproval: true, reviewDecision: 'REVIEW_REQUIRED' });

    expect(rows[0]).toMatchObject({ state: 'stale', who: ['luis'] });
    expect(repos[0]).toMatchObject({ old: 1 });
  });

  it('says what else keeps it from merging, by what comes first', () => {
    const hold = (over: Partial<OpenPr>) => {
      const [row] = own({ reviewDecision: 'APPROVED', ...over }).own;

      return [row?.state, row?.hold];
    };
    const check = (outcome: 'passed' | 'pending' | 'failed') => ({ name: outcome, outcome });

    expect(hold({ checks: [check('passed')], mergeable: 'UNKNOWN' })).toEqual(['approved', undefined]);
    expect(hold({ held: 'rules' })).toEqual(['held', 'rules']);
    expect(hold({ held: 'rules', checks: [check('pending')] })).toEqual(['held', 'pending']);
    expect(hold({ checks: [check('pending'), check('failed')] })).toEqual(['held', 'failed']);
    expect(hold({ held: 'rules', mergeable: 'CONFLICTING' })).toEqual(['held', 'conflicts']);
  });

  it('counts without a rule only when it is of someone who can write', () => {
    const writer = own({ standing: 'APPROVED' }).own[0];
    const reader = own({}).own[0];

    expect(writer).toMatchObject({ state: 'approved', who: ['luis'] });
    expect(reader).toMatchObject({ state: 'unasked' });
  });
});

describe('what each repo has waiting', () => {
  it('counts them by age, with who has the most', () => {
    const prs = [
      pr(1, { asked: [{ name: 'luis', at: ago(0.5) }] }),
      pr(2, { asked: [{ name: 'luis', at: ago(2) }] }),
      pr(3, { asked: [{ name: 'carla', at: ago(4) }] }),
      pr(4, {}, { reviewDecision: 'REVIEW_REQUIRED' }),
      pr(5),
    ];

    const { repos, overloaded, loads } = read(prs);

    expect(repos).toEqual([{ repo: REPO, fresh: 1, day: 1, old: 3, unasked: 2, drafts: 0, busiest: { name: 'luis', count: 2 }, people: ['carla', 'luis'] }]);
    expect(loads).toEqual({ luis: 2, carla: 1 });
    expect(overloaded).toBeUndefined();
  });

  it('counts every open one, saying which are drafts and which nobody was asked to review', () => {
    const { repos } = read([
      pr(1, { asked: [{ name: 'luis', at: ago(0.5) }] }),
      pr(2),
      pr(3, {}, { reviewDecision: 'REVIEW_REQUIRED' }),
      pr(4, {}, { reviewDecision: 'APPROVED' }),
      pr(5, { asked: [{ name: 'luis', at: ago(0.5) }] }, { isDraft: true }),
    ]);

    const { fresh, day, old, unasked, drafts, busiest } = repos[0]!;
    expect([fresh + day + old, unasked, drafts, busiest?.count]).toEqual([5, 2, 1, 1]);
  });

  it('names who has too many, with the one that has waited the longest', () => {
    const { overloaded } = read([1, 2, 3, 4].map((n) => pr(n, { asked: [{ name: 'luis', at: ago(n) }] })));

    expect(overloaded).toEqual({ name: 'luis', count: 4, oldest: `${REPO}#4` });
  });

  it('counts only the load of its team in a repo that has one, and of everyone in the others', () => {
    const NOTES = 'northwind/notas';
    const ofCarla = [1, 2, 3, 4].map((n) => pr(n, { asked: [{ name: 'carla', at: ago(n) }] }));
    const ofLuis = pr(5, { asked: [{ name: 'Luis', at: ago(1) }] });
    const reads = [
      { repo: REPO, prs: [...ofCarla, ofLuis] },
      { repo: NOTES, prs: [ofCarla[0]!] },
    ];

    const { repos, overloaded, loads } = reviewsOf('ana', reads, NOW, new Set(), new Map([[REPO, ['luis', 'eva']]]));

    expect(repos.map((r) => [r.repo, r.busiest, r.team])).toEqual([
      [REPO, { name: 'Luis', count: 1 }, true],
      [NOTES, { name: 'carla', count: 1 }, undefined],
    ]);
    expect(overloaded).toBeUndefined();
    expect(loads).toEqual({ carla: 5, Luis: 1 });
  });

  it('goes on with a read kept from before, without its reviews', () => {
    const { review: _review, ...old } = pr(1);

    const { asked, own, repos } = read([old]);

    expect([asked, own]).toEqual([[], []]);
    expect(repos).toEqual([{ repo: REPO, fresh: 0, day: 0, old: 0, unasked: 0, drafts: 0, people: [] }]);
  });
});

describe('since when a pull request waits for each reviewer', () => {
  it('takes it from the list, only for whom it still waits for', () => {
    const listed: PrReview = {
      createdAt: ago(10),
      files: 1,
      said: [],
      asked: [
        { name: 'Luis', at: ago(2) },
        { name: 'carla', at: ago(3) },
        { name: 'eva', at: null },
      ],
    };
    const reviewers: Reviewer[] = [
      { name: 'carla', state: 'changes' },
      { name: 'luis', state: 'waiting' },
      { name: 'eva', state: 'waiting' },
      { name: 'Plataforma', state: 'waiting', team: true },
    ];

    const { reviewers: told } = withSince({ reviewers }, listed);

    expect(told?.map((r) => r.since)).toEqual([undefined, ago(2), undefined, undefined]);
    expect(withSince({ reviewers }, undefined).reviewers).toBe(reviewers);
  });
});

describe('a pull request read on its own', () => {
  const review = (login: string, at: string) => ({ author: { id: login, login }, state: 'approved' as const, body: '', at: new Date(at), commitSha: 'a' });
  const change = (reviews: ReturnType<typeof review>[]) =>
    ({ createdAt: new Date(ago(10)), changedFiles: 3, reviews, reviewRequests: [] }) satisfies Partial<ListedChange>;

  it('still waits for whoever was asked, but not for who answered since', () => {
    const listed = prReviewOf({
      ...change([]),
      reviewRequests: [
        { who: { id: '1', login: 'luis' }, at: new Date(ago(2)) },
        { who: { id: '2', login: 'carla' }, at: new Date(ago(2)) },
        { who: { id: '3', login: 'ana' }, at: new Date(ago(2)) },
      ],
    });

    const after = reviewAfter(listed, change([review('luis', ago(1)), review('ana', ago(4))]));

    expect(after.asked.map((a) => a.name)).toEqual(['carla', 'ana']);
    expect(after).toMatchObject({ files: 3, said: [{ name: 'luis' }, { name: 'ana' }] });
  });
});
