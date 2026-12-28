import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';

const h = vi.hoisted(() => ({
  on: true,
  code: {} as Record<string, unknown>,
  asked: [] as string[][],
  open: {} as Record<string, string[][]>,
  asker: null as string | null,
}));
vi.mock('@platform/config/config.js', () => ({
  config: {
    get reviewsEnabled() {
      return h.on;
    },
  },
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@domains/model/responsible.js', () => ({ responsibleLogin: async () => h.asker }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({ code: h.code, project: { repo }, change: (n: number) => ({ id: `#${n}` }) }),
}));

const { assignReviewer, pickReviewer } = await import('../assign.js');

const REPO = 'northwind/shoppingcart';
const TEAMS: Record<string, string[]> = { web: ['ana', 'luis', 'carla'], pagos: ['eva', 'sofia'] };
const person = (login: string) => ({ id: login, login });
const opened = (over: object = {}) => ({ state: 'open', draft: false, author: person('app[bot]'), ...over });
const asks = (people: string[], teams: string[] = []) => ({ people: people.map(person), teams });
const run = (reviewers: RepoEntry['reviewers'] | null = { team: 'web', max: 2, exclude: [] }) =>
  assignReviewer({} as Db, {
    entry: { productRepo: REPO, productRepoPath: '/x', ...(reviewers ? { reviewers } : {}) },
    repos: [REPO, 'northwind/notas'],
    pr: 9,
    workId: 'w1',
    ownersMs: 0,
  });

beforeEach(() => {
  h.on = true;
  h.asked = [];
  h.asker = null;
  // Whom each open pull request waits for, by repo.
  h.open = { [REPO]: [['ana']], 'northwind/notas': [['Ana'], ['luis']] };
  h.code = {
    reviewAsks: async () => asks([]),
    getChange: async () => opened(),
    teamMembers: vi.fn(async (_: unknown, team: string) => TEAMS[team]!.map(person)),
    listChanges: async ({ repo }: { repo: string }) =>
      h.open[repo]!.map((who) => ({ draft: false, reviewRequests: who.map((l) => ({ who: person(l), at: null })) })),
    requestReview: async (_: unknown, logins: string[]) => h.asked.push(logins),
  };
});

describe('assigning who reviews', () => {
  it('asks whoever of the team has the fewest waiting, in all the repos', async () => {
    expect(await run()).toEqual(['carla']);
    expect(h.asked).toEqual([['carla']]);
  });

  it('leaves out who asked for the work, the author, the excluded and the full', async () => {
    h.asker = 'carla';
    h.code.getChange = async () => opened({ author: person('luis') });
    // Ana has two already, the most she may.
    expect(await run()).toEqual([]);
    expect(await run({ team: 'web', max: 3, exclude: ['ANA'] })).toEqual([]);
    expect(h.asked).toEqual([]);

    expect(await run({ team: 'web', max: 3, exclude: [] })).toEqual(['ana']);
  });

  it('does nothing when a code owner was asked, and takes one of the team that owns it', async () => {
    h.code.reviewAsks = async () => asks(['eva']);
    expect(await run()).toEqual([]);

    h.code.reviewAsks = async () => asks([], ['pagos']);
    const [who] = await run();
    expect(TEAMS.pagos).toContain(who);
  });

  it('asks once a person of two teams that own the code', async () => {
    TEAMS.datos = ['eva', 'sofia'];
    h.code.reviewAsks = async () => asks([], ['pagos', 'datos']);

    expect(await run()).toHaveLength(1);
  });

  it('asks nobody without a team, with Reviews off, on a draft or once closed', async () => {
    expect(await run(null)).toEqual([]);
    h.code.getChange = async () => opened({ draft: true });
    expect(await run()).toEqual([]);
    h.code.getChange = async () => opened({ state: 'merged' });
    expect(await run()).toEqual([]);
    h.on = false;
    expect(await run()).toEqual([]);

    expect(h.code.teamMembers).not.toHaveBeenCalled();
  });

  it('takes turns among those who are even', () => {
    const of = (turn: number) => pickReviewer({ people: ['luis', 'ana'], loads: new Map(), max: 1, not: [], turn });

    expect([1, 2, 3].map(of)).toEqual(['luis', 'ana', 'luis']);
  });
});
