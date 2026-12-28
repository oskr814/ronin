import { sameLogin } from '@platform/integrations/contract/login.js';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import type { Discussion, PrReview, Reviewer } from './types.js';

// Where each reviewer of a PR stands, for its card on the page: who asked
// for changes, whose review it waits for, who approved it and who only
// commented. One asked again after deciding is waited for: what they said
// before is on the conversation.

const DECIDED = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes' } as const;
const ORDER: Reviewer['state'][] = ['changes', 'waiting', 'approved', 'commented'];

interface Read {
  author: string;
  decisions: NonNullable<Discussion['decisions']>;
  // Who sent a review of any kind and of which commit, the oldest first.
  wrote: Array<{ name: string; sha?: string }>;
  requested: ChangeDiscussion['requested'];
}

export function reviewersOf({ author, decisions, wrote, requested }: Read): Reviewer[] {
  const found = new Map<string, Reviewer>();
  const last = new Map(wrote.flatMap((w) => (w.sha ? [[w.name.toLowerCase(), w.sha] as const] : [])));
  const put = (name: string, state: Reviewer['state']) => {
    if (name && !sameLogin(name, author))
      found.set(name.toLowerCase(), { name, state, ...(last.has(name.toLowerCase()) ? { sha: last.get(name.toLowerCase())! } : {}) });
  };

  for (const { name } of wrote) put(name, 'commented');
  for (const d of decisions) put(d.author, DECIDED[d.state]);
  for (const person of requested.people) if (person.login) put(person.login, 'waiting');
  const teams = requested.teams.map((name): Reviewer => ({ name, state: 'waiting', team: true }));

  return inOrder([...found.values(), ...teams]);
}

const inOrder = (reviewers: Reviewer[]) => [...reviewers].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

// Since when it waits for each one, from the list of open pull requests: the
// page's own read doesn't say it.
export function withSince<P extends Pick<Discussion, 'reviewers'>>(pr: P, listed: PrReview | undefined): P {
  if (!listed || !pr.reviewers) return pr;

  const at = (r: Reviewer) => (r.state === 'waiting' && !r.team ? listed.asked.find((a) => a.name !== null && sameLogin(a.name, r.name))?.at : null);

  return {
    ...pr,
    reviewers: pr.reviewers.map((r) => {
      const since = at(r);
      return since ? { ...r, since } : r;
    }),
  };
}

// Someone's review just decided, before it's read again.
export function withReviewer(reviewers: Reviewer[] | undefined, name: string, state: Reviewer['state']): Reviewer[] {
  return inOrder([...(reviewers ?? []).filter((r) => r.team || !sameLogin(r.name, name)), { name, state }]);
}

// Whose review can be asked again: those who asked for changes, but for whoever asks.
export const toAskAgain = (pr: Pick<Discussion, 'reviewers'>, login: string | null | undefined): string[] =>
  (pr.reviewers ?? []).filter((r) => r.state === 'changes' && !(login && sameLogin(r.name, login))).map((r) => r.name);

export function askedAgain(pr: Discussion, by: string): Discussion {
  const asked = toAskAgain(pr, by);

  return { ...pr, reviewers: asked.reduce<Reviewer[]>((all, name) => withReviewer(all, name, 'waiting'), pr.reviewers ?? []) };
}

// Whose review is asked, and whose isn't any more: people by their login, and
// teams as `team:<name>`.
export interface ReviewersChange {
  ask: string[];
  drop: string[];
}

// As many as GitHub takes for one pull request.
const MAX_ASKED = 15;
const REVIEWER = /^([\w-]{1,100}|team:[\w.-]{1,100})$/;

const TEAM = 'team:';
export const teamOf = (name: string): string | null => (name.startsWith(TEAM) ? name.slice(TEAM.length) : null);

// Apart, as the integration takes them.
export const splitTeams = (names: string[]) => ({ people: names.filter((n) => teamOf(n) === null), teams: names.flatMap((n) => teamOf(n) ?? []) });

export function reviewersChange(body: Record<string, unknown>): ReviewersChange | null {
  const list = (value: unknown) =>
    Array.isArray(value) && value.length <= MAX_ASKED && value.every((v) => typeof v === 'string' && REVIEWER.test(v)) ? (value as string[]) : null;
  const ask = list(body.ask ?? []);
  const drop = list(body.drop ?? []);

  return ask && drop && ask.length + drop.length > 0 ? { ask, drop } : null;
}

export function withReviewers(pr: Discussion, { ask, drop }: ReviewersChange): Discussion {
  const [asked, dropped] = [splitTeams(ask), splitTeams(drop)];
  const has = (names: string[], name: string) => names.some((n) => sameLogin(n, name));
  const left = (pr.reviewers ?? []).filter((r) =>
    r.team ? !has([...dropped.teams, ...asked.teams], r.name) : r.state !== 'waiting' || !has(dropped.people, r.name),
  );
  const teams = asked.teams.map((name): Reviewer => ({ name, state: 'waiting', team: true }));

  return { ...pr, reviewers: asked.people.reduce<Reviewer[]>((all, name) => withReviewer(all, name, 'waiting'), inOrder([...left, ...teams])) };
}
