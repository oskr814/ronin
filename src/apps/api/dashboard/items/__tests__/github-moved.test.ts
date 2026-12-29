import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { FakeCode } from '@platform/integrations/fakes/code.js';
import type { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// What changed, read by its numbers and not with the whole repo.
const { fakeRepoCode, fakeRepoIssues, issueNumbered, openPr } = await import('./fake-code.js');
const repo = vi.hoisted(() => ({ code: null as unknown, issues: null as unknown }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo.code }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => repo.issues }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: async () => null }) }));
vi.mock('@platform/state/local-state.js', () => ({ getBlocks: async () => ({}), getOwnApprovals: async () => ({}), approvedHere: () => false }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('../works.js', () => ({ modelWorks: async () => [] }));
vi.mock('@domains/previews/preview.js', () => ({ listPreviewStates: async () => [] }));
const REPO = 'acme/product';
const ENTRY = { productRepo: REPO, productRepoPath: '/tmp/x' };
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [ENTRY] }));

const { repoGithub, resetGithubCache } = await import('../github.js');
const { rereadGithub } = await import('../github-moved.js');

let fake: FakeCode;
let tracker: FakeIssues;
let whole: MockInstance<FakeIssues['openWorks']>;
let listed: MockInstance<FakeCode['listChanges']>;
const byNumber = () => listed.mock.calls.flatMap(([, filter]) => (filter?.numbers ? [filter.numbers] : []));
const until = (check: (read: NonNullable<Awaited<ReturnType<typeof repoGithub>>>) => void) => vi.waitFor(async () => check((await repoGithub(ENTRY))!));

beforeEach(() => {
  ({ fake, code: repo.code } = fakeRepoCode(REPO));
  ({ fake: tracker, issues: repo.issues } = fakeRepoIssues(REPO));
  resetGithubCache();
  issueNumbered(tracker, 405, { title: 'Exportar' });
  whole = vi.spyOn(tracker, 'openWorks');
  listed = vi.spyOn(fake, 'listChanges');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what changed in a repo', () => {
  it('is read by its numbers: the ones that moved, a new one and the ones that ended', async () => {
    const moved = await openPr(fake, REPO, 881, 'uno');
    const merged = await openPr(fake, REPO, 882, 'dos', { title: 'Exportar a Excel', body: 'Closes #405' });
    await openPr(fake, REPO, 883, 'tres');
    await repoGithub(ENTRY);
    fake.world.setCheck(moved, 'test', 'failure');
    await fake.merge(merged, null);
    await openPr(fake, REPO, 884, 'cuatro');
    tracker.world.close(tracker.workRef({ repo: REPO }, 405), 'completed');

    rereadGithub(REPO, [881, 882, 884, 405]);

    await until((read) => {
      expect(read.prs.map((pr) => pr.number).sort()).toEqual([881, 883, 884]);
      expect(read.prs.find((pr) => pr.number === 881)?.checks).toEqual([{ name: 'test', outcome: 'failed' }]);
      expect(read.openIssues).toEqual([]);
      expect(read.closed).toEqual({ 405: 'completed', 882: 'merged' });
      expect(read.closedTitles).toEqual({ 405: 'Exportar', 882: 'Exportar a Excel' });
      expect(read.closedBy).toEqual({ 405: 882 });
    });
    expect(whole).toHaveBeenCalledOnce();
  });

  it('adds up what changes while it reads: one more read, not one per change', async () => {
    for (const n of [881, 882, 883]) await openPr(fake, REPO, n, `rama-${n}`);
    await repoGithub(ENTRY);

    for (const n of [881, 882, 883, 882]) rereadGithub(REPO, [n]);

    await vi.waitFor(() => expect(byNumber().flat().sort()).toEqual([881, 882, 883]));
    expect(byNumber().length).toBeLessThanOrEqual(2);
    expect(whole).toHaveBeenCalledOnce();
  });

  it('waits for the limit to pass, and then reads what was left', async () => {
    const ref = await openPr(fake, REPO, 881, 'uno');
    await repoGithub(ENTRY);
    fake.world.setCheck(ref, 'test', 'success');
    fake.failures.failNext('listChanges', new IntegrationError('rate_limited', 'límite', { resetAt: new Date(Date.now() + 500) }));

    rereadGithub(REPO, [881]);
    await vi.waitFor(() => expect(byNumber()).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 100));
    const during = byNumber().length;

    expect(during).toBe(1);
    await vi.waitFor(async () => expect((await repoGithub(ENTRY))?.prs[0]?.checks).toHaveLength(1), { timeout: 3_000 });
    expect(whole).toHaveBeenCalledOnce();
  });

  it('is not read by its numbers when nobody has the dashboard open', async () => {
    rereadGithub(REPO, [881]);
    await new Promise((done) => setTimeout(done, 10));

    expect(listed).not.toHaveBeenCalled();
  });
});
