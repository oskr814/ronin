import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';
import type { Actor, ExternalRef } from '@platform/integrations/contract/common.js';

// What the tick merges by the account ronin works with (#1393), against the
// fake of the code integration, in a repo without rules about reviews.

const REPO = 'northwind/shoppingcart';
const ANA = { id: '7', login: 'ana' };
const BOT = { id: '900', login: 'ronin-de-ana[bot]' };
const APP: Actor = { profile: 'app', distinctActor: true, identity: BOT };
const TOKEN: Actor = { profile: 'personal', distinctActor: false, identity: ANA };

const state = vi.hoisted(() => ({
  repo: null as unknown,
  mode: { mode: 'personal' as string | undefined, githubLogin: 'ana', personalAutoMerge: true },
  on: new Set<number>(),
  known: [] as number[],
  defaulted: undefined as number[] | undefined,
  own: {} as Record<string, { sha: string; by: string; at: string }>,
  reviewed: {} as Record<string, string>,
  seeded: true,
  imported: 0,
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/integrations/github/legacy-labels.js', () => ({
  githubClientOf: () => ({}),
  openPullsWithLabels: async () => {
    state.imported += 1;
    return [];
  },
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', worktreeBaseRef: 'origin/main' }) }));
vi.mock('@platform/config/config.js', () => ({ config: state.mode }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: vi.fn() }));
vi.mock('@domains/model/open-changes.js', () => ({ openChangeNumbers: async () => state.known }));
vi.mock('@domains/model/pr-flags.js', () => ({
  autoMergePrs: async () => new Set(state.on),
  importAutoMerge: async () => {},
  setAutoMergeFlag: async (_db: unknown, _repo: string, pr: number, on: boolean) => {
    if (on) state.on.add(pr);
    else state.on.delete(pr);
  },
}));
vi.mock('@platform/state/local-state.js', () => ({
  getInternalReviews: async () => ({ reviewed: state.reviewed, failed: {}, failedAt: {}, seeded: state.seeded }),
  seedInternalReviews: async (open: Array<{ number: number; headRefOid: string }>) => {
    for (const pr of open) state.reviewed[pr.number] ??= pr.headRefOid;
    state.seeded = true;
  },
  getAutoMergeDefaulted: async () => state.defaulted,
  setAutoMergeDefaulted: async (prs: number[]) => {
    state.defaulted = prs;
  },
  getOwnApprovals: async () => state.own,
  approvedHere: (own: typeof state.own, pr: { number: number; headRefOid: string }) => own[pr.number]?.sha === pr.headRefOid,
  forgetOwnApproval: async (n: number) => {
    delete state.own[n];
  },
  labelsImported: async () => false,
  markLabelsImported: async () => {},
}));

const { sweepMerges } = await import('../sweep-merges.js');

let repo: FakeRepo;

function works(actor: Actor): void {
  repo = fakeRepo(REPO, { actor });
  state.repo = repo;
}

// One of ronin's pull requests, green and reviewed by it.
async function part(number: number, issue: number): Promise<ExternalRef> {
  const pr = await repo.open({ branch: `ronin/${issue}/slice-1`, number });
  repo.code.world.setCheck(pr, 'CI', 'success');
  state.reviewed[number] = await headOf(pr);

  return pr;
}
const headOf = async (pr: ExternalRef) => (await repo.code.getChange(pr)).headSha;
const stateOf = async (pr: ExternalRef) => (await repo.code.getChange(pr)).state;

beforeEach(() => {
  Object.assign(state, { on: new Set(), known: [], defaulted: [], own: {}, reviewed: {}, seeded: true, imported: 0 });
  Object.assign(state.mode, { mode: 'personal', personalAutoMerge: true });
});

describe('sweepMerges in a personal installation', () => {
  it('with an App, merges what the person approved on GitHub, though the base has no rule about reviews', async () => {
    // Arrange
    works(APP);
    const pr = await part(10, 5);
    state.known = [10];

    // Act
    const before = await sweepMerges();
    const waiting = await stateOf(pr);
    repo.code.world.approve(pr, ANA);
    const after = await sweepMerges();

    // Assert
    expect([before, waiting]).toEqual([false, 'open']);
    expect([after, await stateOf(pr)]).toEqual([true, 'merged']);
  });

  it('off, as it comes, merges nothing by itself, not even one that had it on', async () => {
    // Arrange
    state.mode.personalAutoMerge = false;
    works(APP);
    const pr = await part(10, 5);
    state.known = [10];
    state.on.add(10);
    repo.code.world.approve(pr, ANA);

    // Act
    const merged = await sweepMerges();

    // Assert
    expect([merged, await stateOf(pr)]).toEqual([false, 'open']);
  });

  it('waits while someone asks for changes, or for the approval of new commits', async () => {
    // Arrange
    works(APP);
    const disputed = await part(10, 5);
    const moved = await part(11, 6);
    state.known = [10, 11];
    repo.code.world.requestChanges(disputed, ANA, 'Falta un caso');
    repo.code.world.approve(moved, ANA);
    repo.code.world.push(repo.project, 'ronin/6/slice-1', { 'b.ts': 'otro' });
    repo.code.world.setCheck(moved, 'CI', 'success');
    state.reviewed[11] = await headOf(moved);

    // Act
    await sweepMerges();

    // Assert
    expect([await stateOf(disputed), await stateOf(moved)]).toEqual(['open', 'open']);
  });

  it("leaves a team ronin's pull requests alone: not turned on, not merged, its labels not read", async () => {
    // Arrange
    works(APP);
    const mine = await part(10, 5);
    const theirs = await part(20, 5);
    state.known = [10];
    state.seeded = false;
    delete state.reviewed[20];
    repo.code.world.approve(theirs, ANA);

    // Act
    await sweepMerges();

    // Assert
    expect([...state.on]).toEqual([10]);
    expect([await stateOf(mine), await stateOf(theirs)]).toEqual(['open', 'open']);
    expect(state.reviewed[20]).toBeUndefined();
    expect(state.imported).toBe(0);
  });

  it("doesn't turn it on for one linked by hand that another account opened", async () => {
    // Arrange
    works(TOKEN);
    await part(10, 5);
    Object.assign(repo.code, { actor: APP });
    state.known = [10];

    // Act
    await sweepMerges();

    // Assert
    expect([...state.on]).toEqual([]);
  });

  it('asks GitHub nothing with nothing open, and takes the next one opened as new', async () => {
    // Arrange
    works(APP);
    state.defaulted = undefined;
    const list = vi.spyOn(repo.code, 'listChanges');

    // Act
    await sweepMerges();
    const asked = list.mock.calls.length;
    await part(10, 5);
    state.known = [10];
    await sweepMerges();

    // Assert
    expect(asked).toBe(0);
    expect([...state.on]).toEqual([10]);
  });

  it("with the person's own token, merges only what they approved in ronin", async () => {
    // Arrange
    works(TOKEN);
    const approved = await part(10, 5);
    const other = await part(11, 6);
    state.known = [10, 11];
    state.on.add(11);
    state.own = { 10: { sha: await headOf(approved), by: 'ana', at: '2026-12-30T00:00:00Z' } };

    // Act
    await sweepMerges();

    // Assert
    expect([await stateOf(approved), await stateOf(other)]).toEqual(['merged', 'open']);
    expect([...state.on]).toEqual([11]);
  });
});

describe('sweepMerges with a team', () => {
  it("still asks for the base's rule: an approval alone doesn't merge", async () => {
    // Arrange
    Object.assign(state.mode, { mode: undefined, personalAutoMerge: false });
    works(APP);
    const pr = await part(10, 5);
    repo.code.world.approve(pr, ANA);

    // Act
    await sweepMerges();

    // Assert
    expect([...state.on]).toEqual([10]);
    expect(await stateOf(pr)).toBe('open');
  });
});
