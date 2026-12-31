import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';

// The host's own auto-merge (#1667), against the fake of the code integration.

const REPO = 'northwind/shoppingcart';
const ANA = { id: '7', login: 'ana' };

const state = vi.hoisted(() => ({ repo: null as unknown, on: new Set<number>(), own: {} as Record<string, { sha: string; by: string; at: string }> }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@domains/model/pr-flags.js', () => ({
  setAutoMergeFlag: async (_db: unknown, _repo: string, pr: number, on: boolean) => void (on ? state.on.add(pr) : state.on.delete(pr)),
}));
vi.mock('@platform/state/local-state.js', () => ({
  getOwnApprovals: async () => state.own,
  approvedHere: (own: typeof state.own, pr: { number: number; headRefOid: string }) => own[pr.number]?.sha === pr.headRefOid,
}));

const { nativeRefusal, turnOffNativeAutoMerge, turnOnNativeAutoMerge } = await import('../native-auto-merge.js');

let repo: FakeRepo;
beforeEach(() => {
  repo = fakeRepo(REPO);
  Object.assign(state, { repo, on: new Set(), own: {} });
});

const STATUS = {
  number: 5,
  state: 'OPEN' as const,
  reviewDecision: 'REVIEW_REQUIRED' as const,
  standing: '' as const,
  staleApproval: false,
  baseRefName: 'main',
  headRefOid: 'abc',
};

describe('nativeRefusal', () => {
  it('lets the host wait for the approval its rules ask for', () => {
    expect(nativeRefusal(STATUS, false)).toBeNull();
  });

  it('refuses where the host would merge without a current approval', () => {
    const none = nativeRefusal({ ...STATUS, reviewDecision: '' }, false);
    const stale = nativeRefusal({ ...STATUS, staleApproval: true }, false);

    expect(none).toContain('no exige una aprobación');
    expect(stale).toContain('después de la aprobación');
  });

  it('takes the approval there is where the base has no rule: a review, or one given in ronin', () => {
    const reviewed = nativeRefusal({ ...STATUS, reviewDecision: '', standing: 'APPROVED' }, false);
    const here = nativeRefusal({ ...STATUS, reviewDecision: '' }, false, { 5: { sha: 'abc', by: 'ana', at: '' } });

    expect([reviewed, here]).toEqual([null, null]);
  });

  it('refuses one with conflicts, and one no longer open', () => {
    expect(nativeRefusal(STATUS, true)).toContain('conflictos con `main`');
    expect(nativeRefusal({ ...STATUS, state: 'MERGED' }, false)).toContain('ya no está abierto');
  });
});

describe('turning it on and off', () => {
  it("turns on the host's in the person's name, and takes off ronin's", async () => {
    repo.code.world.requireApprovals(repo.project, 'main', 1);
    const ref = await repo.open({ branch: 'feat/envio', number: 5 });
    state.on.add(5);

    const answer = await turnOnNativeAutoMerge(5, ANA);

    expect(answer).toMatchObject({ refused: false, reply: expect.stringContaining('Auto-merge de GitHub activado') });
    expect((await repo.code.getChange(ref)).autoMerge).toBe(true);
    expect(state.on.has(5)).toBe(false);
  });

  it('touches nothing when it refuses', async () => {
    const ref = await repo.open({ branch: 'feat/envio', number: 5 });

    const answer = await turnOnNativeAutoMerge(5, ANA);

    expect(answer.refused).toBe(true);
    expect((await repo.code.getChange(ref)).autoMerge).toBe(false);
  });

  it("turns off the host's, and does nothing without one", async () => {
    repo.code.world.requireApprovals(repo.project, 'main', 1);
    const ref = await repo.open({ branch: 'feat/envio', number: 5 });
    await turnOnNativeAutoMerge(5, ANA);

    await turnOffNativeAutoMerge(5);
    await turnOffNativeAutoMerge(5);

    expect((await repo.code.getChange(ref)).autoMerge).toBe(false);
  });
});
