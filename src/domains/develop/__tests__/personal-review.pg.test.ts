import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// In personal mode (#1635), the merge of what was approved in ronin and the
// internal review it waits for: the sweep, the planner and the local state,
// against a real Postgres and the fake code host.
const held = vi.hoisted(() => ({ db: null as unknown, repo: null as unknown }));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<{ config: object }>();

  return { ...real, config: Object.assign(real.config, { mode: 'personal', githubLogin: 'ana' }) };
});
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => held.db }));
vi.mock('@platform/integrations/registry/code-of.js', async (importOriginal) => ({ ...(await importOriginal<object>()), codeOf: async () => held.repo }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), metric: vi.fn() } }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const state = await import('@platform/state/local-state.js');
const { startInternalReviews } = await import('@domains/review/internal.js');
const { planWork } = await import('../planner/planner.js');
const { sweepOwnApproved } = await import('../auto-merge.js');

const ANA = { id: '7', login: 'ana' };
const NUMBER = 30;
const BRANCH = 'ronin/12/slice-1';

describe.skipIf(!TEST_DATABASE_URL)('the internal review in personal mode', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let repo: FakeRepo;
  let pr: ExternalRef;
  let change: string;
  let name: string;
  let made = 0;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    held.db = db;
  });
  afterAll(async () => drop());

  // A work's only part, with its pull request open, green and approved in ronin.
  beforeEach(async () => {
    made += 1;
    name = `contoso/tienda-${made}`;
    const id = async (query: { executeTakeFirstOrThrow: () => Promise<{ id: string }> }) => (await query.executeTakeFirstOrThrow()).id;
    const conn = await id(
      db
        .insertInto('connections')
        .values({ integration: 'github', name, roles: ['code'], actor_profile: 'personal', config: '{}' })
        .returning('id'),
    );
    const workspace = await id(
      db
        .insertInto('workspaces')
        .values({ slug: `tienda-${made}`, name, issues_scope: '{}' })
        .returning('id'),
    );
    const project = await id(db.insertInto('projects').values({ workspace_id: workspace, repo: name, config: '{}' }).returning('id'));
    const work = await id(
      db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id'),
    );
    change = await id(db.insertInto('changes').values({ project_id: project, work_id: work, branch: BRANCH, state: 'open' }).returning('id'));
    await db.insertInto('tasks').values({ work_id: work, position: 1, title: 'Parte 1', state: 'in_review', change_id: change }).execute();

    repo = fakeRepo(name, { connectionId: conn, actor: { profile: 'personal', identity: ANA } });
    held.repo = repo;
    pr = await repo.open({ branch: BRANCH, number: NUMBER });
    repo.code.world.setCheck(pr, 'CI', 'success');
    await db
      .insertInto('external_refs')
      .values([
        { entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: `${name}#12` },
        { entity_type: 'change', entity_id: change, connection_id: conn, kind: 'change', external_id: pr.id },
      ])
      .execute();
  });

  const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo({ productRepo: name, productRepoPath: '/tmp/tienda', worktreeBaseRef: 'origin/main' }, fn);
  const headOf = async () => (await repo.code.getChange(pr)).headSha;
  const approve = async () => state.recordOwnApproval(NUMBER, { sha: await headOf(), by: 'ana', at: new Date().toISOString() });
  const push = () => {
    repo.code.world.push(repo.project, BRANCH, { 'total.ts': 'otro' });
    repo.code.world.setCheck(pr, 'CI', 'success');
  };

  // What a pass of the tick does with it: whether it merged, and what the planner asks for.
  async function pass(): Promise<{ merged: boolean; asks: string[] }> {
    await startInternalReviews();
    const merged = await sweepOwnApproved();
    const planned = await planWork(
      {
        db,
        repo: name,
        rootBranch: 'main',
        code: async () => repo.code,
        counters: state.readLocalState,
        skipLinked: true,
        hasSpec: async () => false,
        planRun: async () => null,
        quota: async () => true,
        limits: { checksPending: 30, retarget: 3 },
      },
      12,
    );

    return { merged, asks: planned?.actions.map((a) => a.kind) ?? [] };
  }

  it('reviews a commit that came after, and then merges it', async () => {
    await inRepo(async () => {
      // Arrange
      await state.setInternalReview(NUMBER, { reviewed: await headOf() });
      push();
      await approve();

      // Act
      const waiting = await pass();
      await state.setInternalReview(NUMBER, { reviewed: await headOf() });
      const reviewed = await pass();

      // Assert
      expect(waiting).toEqual({ merged: false, asks: ['internal_review'] });
      expect(reviewed.merged).toBe(true);
    });
  });

  it('runs again one that failed, once it is asked for', async () => {
    await inRepo(async () => {
      // Arrange
      await state.setInternalReview(NUMBER, { failed: await headOf() });

      // Act
      const failed = await pass();
      await state.clearInternalReviewFailure(NUMBER);
      const asked = await pass();

      // Assert
      expect(failed.asks).not.toContain('internal_review');
      expect(asked.asks).toEqual(['internal_review']);
    });
  });

  it("doesn't go over one a person linked by hand", async () => {
    await inRepo(async () => {
      // Arrange
      await db.updateTable('changes').set({ linked_by: 'ana' }).where('id', '=', change).execute();

      // Act
      const { asks } = await pass();

      // Assert
      expect(asks).not.toContain('internal_review');
    });
  });
});
