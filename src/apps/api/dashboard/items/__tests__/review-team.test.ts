import { beforeEach, describe, expect, it, vi } from 'vitest';

const members = vi.hoisted(() => vi.fn());
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({ project: { repo }, code: { teamMembers: members } }),
}));

// Kept in the base: reviewer-lists.pg.test.ts.
vi.mock('../reviewer-lists.js', () => ({
  membersOf: async (_repo: string, { project }: { project: object }, team: string) => (await members(project, team)).map((p: { login: string }) => p.login),
}));

const { forgetReviewTeams, reviewTeams } = await import('../review-team.js');

const REPO = 'northwind/shoppingcart';
const ENTRIES = [{ productRepo: REPO, reviewers: { team: 'pagos', max: 4, exclude: [] } }, { productRepo: 'northwind/notas' }];
const LATER = 11 * 60_000;
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  forgetReviewTeams();
  members.mockReset().mockResolvedValue([{ id: '1', login: 'luis' }]);
});

describe('who is in the team of each repository', () => {
  it('is read in the background and kept, only of the ones with a team', async () => {
    const first = reviewTeams(ENTRIES);
    reviewTeams(ENTRIES);
    await settled();
    const next = reviewTeams(ENTRIES);

    expect([...first]).toEqual([]);
    expect([...next]).toEqual([[REPO, ['luis']]]);
    expect(members).toHaveBeenCalledExactlyOnceWith({ repo: REPO }, 'pagos');
  });

  it('keeps what it knew when it cannot be read again', async () => {
    reviewTeams(ENTRIES);
    await settled();
    members.mockRejectedValue(new Error('sin permiso'));

    reviewTeams(ENTRIES, Date.now() + LATER);
    await settled();

    expect(members).toHaveBeenCalledTimes(2);
    expect([...reviewTeams(ENTRIES)]).toEqual([[REPO, ['luis']]]);
  });

  it('goes without a team that could never be read', async () => {
    members.mockRejectedValue(new Error('sin permiso'));

    reviewTeams(ENTRIES);
    await settled();

    expect(reviewTeams(ENTRIES).size).toBe(0);
  });
});
