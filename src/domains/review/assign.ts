import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry, ReviewAssignment } from '@platform/agents/repo-context.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { responsibleLogin } from '@domains/model/responsible.js';

// Who reviews a pull request the agent just opened: one person of the team
// the repo has chosen (Ajustes → its page), the one with the fewest reviews
// waiting. Without a team nobody is asked: an organization may have
// thousands of people, and it can't be just anybody.
//
// The code owners go first: the integration asks for them on its own. A
// person among them is enough; of a team that owns the code, one of its
// people. Best effort: what fails leaves the pull request without a
// reviewer, to choose one on its page.

// More than these waiting aren't counted.
const OPEN_CHANGES = 100;

// The integration asks for the owners a moment after the pull request opens.
const OWNERS_MS = 5_000;

interface Picking {
  people: string[];
  loads: Map<string, number>;
  max: number;
  // The author, who asked for the work and the ones the repo leaves out.
  not: string[];
  // Turns those who are even: always the first of them would get them all.
  turn: number;
}

const has = (names: string[], name: string) => names.some((n) => sameLogin(n, name));

export function pickReviewer({ people, loads, max, not, turn }: Picking): string | null {
  const load = (name: string) => loads.get(name.toLowerCase()) ?? 0;
  const free = people.filter((name) => !has(not, name) && load(name) < max);
  const least = Math.min(...free.map(load));
  const even = free.filter((name) => load(name) === least).sort((a, b) => a.localeCompare(b));

  return even[turn % even.length] ?? null;
}

// How many reviews wait for each one, in the repos of the installation, as
// Reviews counts them: a draft waits for nobody.
async function readLoads(repos: string[]): Promise<Map<string, number>> {
  const lists = await Promise.all(
    repos.map(async (repo) => {
      const code = await codeOf(repo);
      return code.code.listChanges(code.project, { state: 'open', first: OPEN_CHANGES });
    }),
  );

  const loads = new Map<string, number>();
  for (const { who } of lists.flat().flatMap((change) => (change.draft ? [] : change.reviewRequests))) {
    const name = who?.login?.toLowerCase();
    if (name) loads.set(name, (loads.get(name) ?? 0) + 1);
  }

  return loads;
}

async function peopleOf(code: CodeIntegration, repo: string, team: string): Promise<string[]> {
  return (await code.teamMembers!({ repo }, team)).flatMap((p) => p.login ?? []);
}

export interface Assigning {
  entry: RepoEntry;
  repos: string[];
  pr: number;
  // The model's id of its work, for who asked for it.
  workId: string | null;
  ownersMs?: number;
}

export async function assignReviewer(db: Db, { entry, repos, pr, workId, ownersMs = OWNERS_MS }: Assigning): Promise<string[]> {
  const chosen: ReviewAssignment | undefined = entry.reviewers;
  if (!config.reviewsEnabled || !chosen) return [];

  const repo = entry.productRepo;
  const { code, change } = await codeOf(repo);
  if (!code.teamMembers || !code.reviewAsks || !code.requestReview) return [];

  await new Promise((done) => setTimeout(done, ownersMs));
  const [asks, opened] = await Promise.all([code.reviewAsks(change(pr)), code.getChange(change(pr))]);
  if (opened.state !== 'open' || opened.draft || asks.people.length) return [];

  const [loads, asker] = await Promise.all([readLoads(repos), workId ? responsibleLogin(db, workId) : null]);
  const not = [opened.author?.login, asker, ...chosen.exclude].flatMap((name) => name ?? []);
  const picked: string[] = [];
  for (const team of asks.teams.length ? asks.teams : [chosen.team]) {
    const people = await peopleOf(code, repo, team);
    if (people.some((name) => has(picked, name))) continue;

    const who = pickReviewer({ people, loads, max: chosen.max, not, turn: pr });
    if (who) picked.push(who);
    else log.info(`${repo}#${pr}: nadie de ${team} puede revisarlo ahora; queda sin asignar`);
  }

  if (picked.length) {
    await code.requestReview(change(pr), picked, null);
    log.info(`${repo}#${pr}: la review se le pidió a ${picked.join(', ')}`);
  }

  return picked;
}
