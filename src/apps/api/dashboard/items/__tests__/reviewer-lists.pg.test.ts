import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

const base = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => base.db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { forgetReviewerReads, membersOf } = await import('../reviewer-lists.js');

// Who is in a team, kept in the base: against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('whom a review can be asked of, kept', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const REPO = 'northwind/shoppingcart';
  const teamMembers = vi.fn();
  const code = { code: { teamMembers }, project: { repo: REPO } };
  const age = (hours: number) =>
    db
      .updateTable('reviewer_lists')
      .set({ read_at: new Date(Date.now() - hours * 60 * 60_000).toISOString() })
      .execute();

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    base.db = db;
  });
  afterAll(async () => {
    await drop();
  });
  beforeEach(async () => {
    await db.deleteFrom('reviewer_lists').execute();
    forgetReviewerReads();
    teamMembers.mockReset().mockResolvedValue([{ id: '1', login: 'luis' }]);
  });

  it('is read once, also for several who ask at once, and by its team', async () => {
    const [first, second] = await Promise.all([membersOf(REPO, code, 'pagos'), membersOf(REPO, code, 'pagos')]);
    const later = await membersOf(REPO, code, 'pagos');
    const callsOfOne = teamMembers.mock.calls.length;
    await membersOf(REPO, code, 'envios');

    expect([first, second, later]).toEqual([['luis'], ['luis'], ['luis']]);
    expect(callsOfOne).toBe(1);
    expect(teamMembers).toHaveBeenLastCalledWith({ repo: REPO }, 'envios');
  });

  it('a day later is served as it was, and read again behind it', async () => {
    await membersOf(REPO, code, 'pagos');
    await age(25);
    teamMembers.mockResolvedValue([{ id: '2', login: 'eva' }]);

    const served = await membersOf(REPO, code, 'pagos');

    expect(served).toEqual(['luis']);
    await vi.waitFor(async () => expect(await membersOf(REPO, code, 'pagos')).toEqual(['eva']));
    expect(teamMembers).toHaveBeenCalledTimes(2);
  });

  it('is not read again by a request that found the old one while it was being kept', async () => {
    await membersOf(REPO, code, 'pagos');
    await age(25);
    teamMembers.mockResolvedValue([{ id: '2', login: 'eva' }]);
    let markFound = () => {};
    let release = () => {};
    const found = new Promise<void>((done) => (markFound = done));
    const released = new Promise<void>((done) => (release = done));
    base.db = db.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => {
        markFound();
        await released;

        return result;
      },
    });
    const late = membersOf(REPO, code, 'pagos');
    base.db = db;
    await found;

    await vi.waitFor(async () => expect(await membersOf(REPO, code, 'pagos')).toEqual(['eva']));
    await new Promise((done) => setTimeout(done, 10));
    release();

    expect(await late).toEqual(['eva']);
    expect(teamMembers).toHaveBeenCalledTimes(2);
  });

  it('stays when it cannot be read again, without asking on every request', async () => {
    await membersOf(REPO, code, 'pagos');
    await age(25);
    teamMembers.mockRejectedValue(new IntegrationError('rate_limited', 'límite', { resetAt: new Date(Date.now() + 60_000) }));

    await membersOf(REPO, code, 'pagos');
    await vi.waitFor(() => expect(teamMembers).toHaveBeenCalledTimes(2));
    await new Promise((done) => setTimeout(done, 10));

    expect(await membersOf(REPO, code, 'pagos')).toEqual(['luis']);
    expect(teamMembers).toHaveBeenCalledTimes(2);
  });

  it('fails the first time if there is nothing to serve', async () => {
    teamMembers.mockRejectedValue(new IntegrationError('forbidden', 'GitHub: 403'));

    await expect(membersOf(REPO, code, 'pagos')).rejects.toThrow('403');
  });
});
