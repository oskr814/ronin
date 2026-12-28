import { describe, expect, it } from 'vitest';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import { prDocOf } from '../pr-doc.js';

const change = {
  number: 12,
  title: 'El total',
  body: '',
  state: 'open',
  draft: false,
  checks: [{ name: 'ci', state: 'success' }],
  mergeable: true,
  base: 'main',
  branch: 'b',
  url: '',
  createdAt: new Date(0),
} as unknown as ExternalChange;
const review = (body: string, minute: number) => ({
  ref: { connectionId: 'conn-github', kind: 'review', id: `review:${minute}` },
  author: { login: 'review-bot' },
  body,
  state: 'commented',
  at: new Date(Date.UTC(2026, 9, 21, 14, minute)),
});

const NONE = { decision: null, standing: null, at: null, stale: false };

describe('prDocOf', () => {
  it('waits again for whoever approved other code than the one it has', () => {
    const talk = {
      comments: [],
      threads: [],
      requested: { people: [], teams: [] },
      reviews: [{ ...review('', 0), author: { id: '7', login: 'eva' }, state: 'approved' }],
    } as unknown as ChangeDiscussion;

    const doc = prDocOf(change, { decision: 'review_required', standing: null, at: null, stale: true }, talk, null);

    expect(doc).toMatchObject({ reviewDecision: 'REVIEW_REQUIRED', staleApproval: true, decisions: [], reviewers: [{ name: 'eva', state: 'waiting' }] });
  });

  it('leaves out a review that is only an HTML comment, and keeps the words around the marker of another', () => {
    const talk = {
      comments: [],
      threads: [],
      requested: { people: [], teams: [] },
      reviews: [review('<!-- review-bot:full-review:abc -->', 0), review('LGTM! 🚀\n<!-- pipeline: https://example.com/job/1 -->', 1)],
    } as unknown as ChangeDiscussion;

    const doc = prDocOf(change, NONE, talk, null);

    expect(doc.reviews).toEqual([{ author: 'review-bot', body: 'LGTM! 🚀', state: 'COMMENTED', submittedAt: '2026-10-21T14:01:00.000Z', id: 'review:1' }]);
  });

  it('says where each reviewer stands, whoever is asked again waited for and never its author', () => {
    // Arrange
    const by = (login: string, state: string, minute: number) => ({ ...review('', minute), author: { login }, state });
    const talk = {
      comments: [],
      threads: [],
      reviews: [
        by('eva', 'approved', 0),
        by('luis', 'changes_requested', 1),
        by('carla', 'changes_requested', 2),
        by('sofia', 'commented', 3),
        by('ana', 'commented', 4),
      ],
      requested: { people: [{ id: '3', login: 'Carla' }], teams: ['Plataforma'] },
    } as unknown as ChangeDiscussion;

    // Act
    const doc = prDocOf({ ...change, author: { id: '1', login: 'ana' } }, NONE, talk, null);

    // Assert
    expect(doc.checks).toEqual([{ name: 'ci', outcome: 'passed' }]);
    expect(doc.reviewers).toEqual([
      { name: 'luis', state: 'changes' },
      { name: 'Carla', state: 'waiting' },
      { name: 'Plataforma', state: 'waiting', team: true },
      { name: 'eva', state: 'approved' },
      { name: 'sofia', state: 'commented' },
    ]);
  });

  it('keeps the commit of the last review of each one, asked again or not', () => {
    const at = (login: string, state: string, minute: number, commitSha: string) => ({
      ref: { id: `${login}${minute}` },
      author: { id: login, login },
      body: '',
      state,
      at: new Date(Date.UTC(2026, 0, 5, 12, minute)),
      commitSha,
      url: '',
    });
    const talk = {
      comments: [],
      threads: [],
      reviews: [at('luis', 'changes_requested', 0, 'uno'), at('luis', 'commented', 2, 'dos'), at('eva', 'approved', 1, 'uno')],
      requested: { people: [{ id: '3', login: 'Luis' }], teams: [] },
    } as unknown as ChangeDiscussion;

    const doc = prDocOf({ ...change, author: { id: '1', login: 'ana' } }, NONE, talk, null);

    expect(doc.reviewers).toEqual([
      { name: 'Luis', state: 'waiting', sha: 'dos' },
      { name: 'eva', state: 'approved', sha: 'uno' },
    ]);
  });
});
