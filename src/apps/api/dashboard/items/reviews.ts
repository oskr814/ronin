import type { ExternalChange, MergeHold } from '@platform/integrations/contract/code.js';
import type { ListedChange } from '@platform/integrations/contract/code-content.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { splitTeams, type ReviewersChange } from './reviewers.js';
import type { OpenPr, PrReview } from './types.js';

// The reviews of the repos someone sees, for Hoy and Reviews: the ones asked
// of them, whom their own pull requests wait for, and how much each repo has
// open. A draft waits for nobody yet.

const DAY = 24 * 60 * 60_000;

// With this many waiting for them, whoever has them needs a hand.
const BUSY = 4;

const SAID = { approved: 'approved', changes_requested: 'changes', commented: 'commented' } as const;

type Said = Pick<ExternalChange, 'createdAt' | 'changedFiles' | 'reviews'>;

const saidOf = (change: Said): PrReview['said'] =>
  change.reviews.flatMap((r) => (r.author.login ? [{ name: r.author.login, state: SAID[r.state], at: r.at.toISOString(), sha: r.commitSha }] : []));

export function prReviewOf(change: Said & Pick<ListedChange, 'reviewRequests'>): PrReview {
  return {
    createdAt: change.createdAt.toISOString(),
    files: change.changedFiles,
    asked: change.reviewRequests.map((r) => ({ name: r.who?.login ?? null, at: r.at?.toISOString() ?? null })),
    said: saidOf(change),
  };
}

// Read on its own, a pull request doesn't say whom it waits for: the ones
// the list had, but for whoever sent their review since.
export function reviewAfter(listed: PrReview, change: Said): PrReview {
  const said = saidOf(change);
  const answered = (ask: PrReview['asked'][number]) =>
    said.some((s) => ask.name !== null && sameLogin(s.name, ask.name) && Date.parse(s.at) > Date.parse(ask.at ?? listed.createdAt));

  return { createdAt: listed.createdAt, files: change.changedFiles, asked: listed.asked.filter((ask) => !answered(ask)), said };
}

// Asked again whoever asked for changes, before it's read again (optimistic.ts).
export function reviewAskedAgain(review: PrReview, by: string, at: string): PrReview {
  const waits = (name: string) => review.asked.some((a) => a.name !== null && sameLogin(a.name, name));
  const again = review.said.filter((s) => s.state === 'changes' && !sameLogin(s.name, by) && !waits(s.name));

  return { ...review, asked: [...review.asked, ...again.map((s) => ({ name: s.name, at }))] };
}

// Others asked, or not any more, before it's read again.
export function reviewersMoved(review: PrReview, { ask, drop }: ReviewersChange, at: string): PrReview {
  const [asked, dropped] = [splitTeams(ask), splitTeams(drop)];
  const has = (names: string[], name: string) => names.some((n) => sameLogin(n, name));
  const kept = review.asked.filter((a) => a.name === null || !has(dropped.people, a.name));
  const fresh = asked.people.filter((name) => !kept.some((a) => a.name !== null && sameLogin(a.name, name)));

  // A team has no name here: as many less as were taken off.
  const teams = kept.filter((a) => a.name === null).slice(dropped.teams.length);

  return {
    ...review,
    asked: [...kept.filter((a) => a.name !== null), ...teams, ...fresh.map((name) => ({ name, at })), ...asked.teams.map(() => ({ name: null, at }))],
  };
}

// Someone's review just sent, before it's read again.
export function reviewSent(review: PrReview, by: string, state: 'approved' | 'changes', at: string, sha?: string): PrReview {
  return {
    ...review,
    asked: review.asked.filter((a) => a.name === null || !sameLogin(a.name, by)),
    said: [...review.said.filter((s) => !sameLogin(s.name, by)), { name: by, state, at, ...(sha ? { sha } : {}) }],
  };
}

interface Row {
  // The dashboard's id of the pull request.
  id: string;
  repo: string;
  number: number;
  title: string;
  // Since when it waits.
  since: string;
}

export interface AskedReview extends Row {
  author: string;
  files: number;
  // They had already reviewed it, and were asked again; `moved`, the commits
  // since that review (<from>..<to>), if there are.
  again?: true;
  moved?: string;
  // Asked of a team they're in, not of them.
  team?: true;
}

// What keeps an approved one from merging, by what comes first.
export type Hold = 'conflicts' | 'failed' | 'pending' | MergeHold;

export interface OwnReview extends Row {
  // `held`: approved, and something else keeps it from merging (`hold`).
  // `stale`: approved, and got other code since.
  state: 'changes' | 'waiting' | 'approved' | 'held' | 'stale' | 'unasked';
  hold?: Hold;
  // Who asked for changes, whom it waits for or who approved it.
  who: string[];
  // Whether it got other commits since they asked for changes.
  moved?: boolean;
  // It waits for a team too, which a list doesn't name.
  team?: true;
}

export interface RepoReviews {
  repo: string;
  // All its open pull requests, by how long since their review was asked, or
  // since they opened: drafts and the ones asked of nobody too.
  fresh: number;
  day: number;
  old: number;
  // Of those, the ones whose review nobody was asked for, and the drafts.
  unasked: number;
  drafts: number;
  // Who has the most waiting for them: of its team, if it has one.
  busiest?: { name: string; count: number };
  // It has a team, and only its people's load counts.
  team?: true;
  // Who takes part in the reviews of its open pull requests.
  people: string[];
}

export interface Reviews {
  asked: AskedReview[];
  own: OwnReview[];
  repos: RepoReviews[];
  // Who has too many waiting for them, in all the repos (in one with a team, only its people), and the one that has waited the longest.
  overloaded?: { name: string; count: number; oldest: string };
  // How many wait for each one, in all the repos.
  loads: Record<string, number>;
}

type Read = { repo: string; prs: OpenPr[] };
type Reviewed = OpenPr & { review: PrReview };

const longestFirst = (a: { since: string }, b: { since: string }) => Date.parse(a.since) - Date.parse(b.since);
const earliest = (dates: string[]): string | undefined => [...dates].sort()[0];
const latest = (dates: string[]): string | undefined => [...dates].sort().at(-1);

const rowOf = (repo: string, pr: Reviewed, since: string): Row => ({ id: `${repo}#${pr.number}`, repo, number: pr.number, title: pr.title, since });

const askedAt = (pr: Reviewed, ask: PrReview['asked'][number]) => ask.at ?? pr.review.createdAt;

// Its head isn't the one they reviewed. A read kept from before doesn't say which.
const movedSince = (pr: Reviewed, said: PrReview['said'][number]) => Boolean(said.sha && pr.headRefOid && said.sha !== pr.headRefOid);

function askedOf(login: string, repo: string, pr: Reviewed, waiting: Set<string>): AskedReview[] {
  const byName = pr.review.asked.find((a) => a.name !== null && sameLogin(a.name, login));
  const byTeam = !sameLogin(pr.author, login) && waiting.has(`${repo}#${pr.number}`.toLowerCase()) ? pr.review.asked.find((a) => a.name === null) : undefined;
  const ask = byName ?? byTeam;
  if (!ask) return [];

  const mine = pr.review.said.find((s) => sameLogin(s.name, login));
  const again = mine ? { again: true as const, ...(movedSince(pr, mine) ? { moved: `${mine.sha}..${pr.headRefOid}` } : {}) } : {};

  return [{ ...rowOf(repo, pr, askedAt(pr, ask)), author: pr.author, files: pr.review.files, ...again, ...(byName ? {} : { team: true as const }) }];
}

function holdOf(pr: OpenPr): Hold | undefined {
  if (pr.mergeable === 'CONFLICTING') return 'conflicts';
  for (const outcome of ['failed', 'pending'] as const) if (pr.checks.some((c) => c.outcome === outcome)) return outcome;

  return pr.held;
}

function ownOf(repo: string, pr: Reviewed): OwnReview {
  const { asked, createdAt } = pr.review;
  const waitsFor = (name: string) => asked.some((a) => a.name !== null && sameLogin(a.name, name));
  // Whoever was asked again after deciding is waited for.
  const stands = (state: 'changes' | 'approved') => pr.review.said.filter((s) => s.state === state && !sameLogin(s.name, pr.author) && !waitsFor(s.name));
  const row = (state: OwnReview['state'], who: string[], since: string | undefined): OwnReview => ({ ...rowOf(repo, pr, since ?? createdAt), state, who });

  const by = (state: OwnReview['state'], said: PrReview['said'], at: (dates: string[]) => string | undefined): OwnReview =>
    row(
      state,
      said.map((s) => s.name),
      at(said.map((s) => s.at)),
    );

  const changes = stands('changes');
  if (changes.length) return { ...by('changes', changes, earliest), moved: changes.every((s) => movedSince(pr, s)) };

  const approved = stands('approved');
  const ready = (): OwnReview => {
    const hold = holdOf(pr);

    return hold ? { ...by('held', approved, latest), hold } : by('approved', approved, latest);
  };
  // As the rest of the dashboard says it: one approval may not be enough,
  // and one of other code doesn't count.
  if (pr.reviewDecision === 'APPROVED') return ready();

  if (asked.length) {
    const people = asked.flatMap((a) => a.name ?? []);
    const waiting = row('waiting', people, earliest(asked.map((a) => askedAt(pr, a))));

    return people.length < asked.length ? { ...waiting, team: true } : waiting;
  }
  if (pr.staleApproval) return by('stale', approved, latest);
  // A base without a rule: what those who can write say.
  if (!pr.reviewDecision && pr.standing === 'APPROVED') return ready();

  return row('unasked', [], createdAt);
}

// Who each pull request waits for, once per person.
interface Load {
  id: string;
  name: string;
  since: string;
}

function busiestOf(loads: Load[]): { name: string; count: number; oldest: string } | undefined {
  const byName = new Map<string, Load[]>();
  for (const load of loads) byName.set(load.name, [...(byName.get(load.name) ?? []), load]);
  const [most] = [...byName].sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));

  return most && { name: most[0], count: most[1].length, oldest: [...most[1]].sort(longestFirst)[0]!.id };
}

function repoOf(repo: string, open: Reviewed[], loads: Load[], now: number, team: boolean): RepoReviews {
  const ready = open.filter((pr) => !pr.isDraft);
  const ages = open.map((pr) => now - Date.parse(earliest(pr.review.asked.map((a) => askedAt(pr, a))) ?? pr.review.createdAt));
  const old = ages.filter((age) => age > 3 * DAY).length;
  const day = ages.filter((age) => age > DAY).length - old;
  const busiest = busiestOf(loads);

  const people = ready.flatMap((pr) => [
    ...pr.review.asked.flatMap((a) => a.name ?? []),
    ...pr.review.said.filter((s) => !sameLogin(s.name, pr.author)).map((s) => s.name),
  ]);

  return {
    repo,
    fresh: ages.length - day - old,
    day,
    old,
    unasked: ready.filter((pr) => ownOf(repo, pr).state === 'unasked').length,
    drafts: open.length - ready.length,
    ...(busiest ? { busiest: { name: busiest.name, count: busiest.count } } : {}),
    ...(team ? { team: true as const } : {}),
    people: [...new Set(people)].sort((a, b) => a.localeCompare(b)),
  };
}

// The repos with something that waits for a team.
export const askingTeams = (reads: Read[]): string[] =>
  reads.filter(({ prs }) => prs.some((pr) => !pr.isDraft && pr.review?.asked.some((a) => a.name === null))).map((r) => r.repo);

// `waiting`: the ones that wait for them, a team's too (team-asks.ts).
// `teams`: who reviews each repo that has a team (review-team.ts).
export function reviewsOf(login: string, reads: Read[], now = Date.now(), waiting = new Set<string>(), teams = new Map<string, string[]>()): Reviews {
  const asked: AskedReview[] = [];
  const own: OwnReview[] = [];
  const repos: RepoReviews[] = [];
  const all: Load[] = [];
  const watched: Load[] = [];

  for (const { repo, prs } of reads) {
    const open = prs.filter((pr): pr is Reviewed => pr.review !== undefined);
    const ready = open.filter((pr) => !pr.isDraft);
    const loads = ready.flatMap((pr) =>
      pr.review.asked.flatMap((a) => (a.name === null ? [] : [{ id: `${repo}#${pr.number}`, name: a.name, since: askedAt(pr, a) }])),
    );
    const team = teams.get(repo);
    const counted = team ? loads.filter((load) => team.some((name) => sameLogin(name, load.name))) : loads;

    asked.push(...ready.flatMap((pr) => askedOf(login, repo, pr, waiting)));
    own.push(...ready.filter((pr) => sameLogin(pr.author, login)).map((pr) => ownOf(repo, pr)));
    repos.push(repoOf(repo, open, counted, now, team !== undefined));
    all.push(...loads);
    watched.push(...counted);
  }
  const most = busiestOf(watched);

  const loads: Record<string, number> = {};
  for (const { name } of all) loads[name] = (loads[name] ?? 0) + 1;

  return { asked: asked.sort(longestFirst), own: own.sort(longestFirst), repos, ...(most && most.count >= BUSY ? { overloaded: most } : {}), loads };
}
