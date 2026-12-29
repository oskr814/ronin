import { join } from 'node:path';
import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { buildBaseCopy, checkoutAgent, ensureAppWorktree, removeAppCheckout } from './app.js';
import { takeAppTurn } from './budget.js';
import { SHARED_DATA } from './box/definition.js';
import { manifestAt } from './manifest.js';
import type { StepTiming } from './types.js';

// The shared copy of an app's base data (#1586, runtime/app/base-copy.ts),
// made from the main branch in a worker of its own (base-worker.ts): when a
// preview finds there's none for its database, or when someone asks for a
// newer one. What the previews start from meanwhile doesn't change.

export interface BaseDataRequest {
  repo: string;
  app: string;
  by?: string;
  // A person asked: even if there's a copy already.
  refresh?: boolean;
}

const WORKER = 'domains/runtime/base-worker';
const TURN_MS = 60 * 60_000;

const mainRef = () => activeRepo().worktreeBaseRef ?? config.worktreeBaseRef;
const lockOf = (app: string) => worktreeLock(`base-data-${app}`);

const launchBaseData = (request: BaseDataRequest): void => void launchWorker(WORKER, request);

// How the copy of a repo is going, for whoever wrote its manifest.
export interface BaseDataView {
  status: 'building' | 'ready' | 'failed';
  error: string | null;
  steps: StepTiming[];
  by: string | null;
  startedAt: string;
  // The copy there is, which a later try that failed doesn't take away.
  copy: { sha: string; at: string } | null;
}

// A person asks for a new copy: saving the manifest, or from its page. It
// says so right away: the worker may wait for its turn.
export async function askBaseData(repo: string, by: string): Promise<void> {
  await started(repo, SHARED_DATA, by);
  launchBaseData({ repo, app: SHARED_DATA, by, refresh: true });
}

// How long its worker may take to start before it's taken for gone.
const STARTS_IN_MS = 5 * 60_000;

// On the active repo.
export async function baseDataView(now = Date.now()): Promise<BaseDataView | null> {
  const row = await baseDataOf(activeRepo().productRepo, SHARED_DATA);
  if (!row) return null;

  const cut = row.status === 'building' && now - row.started_at.getTime() > STARTS_IN_MS && !(await lockOf(SHARED_DATA).busy());

  return {
    status: cut ? 'failed' : row.status,
    error: cut ? 'Se cortó antes de terminar.' : row.error,
    steps: row.steps as StepTiming[],
    by: row.requested_by,
    startedAt: row.started_at.toISOString(),
    copy: row.sha && row.copied_at ? { sha: row.sha, at: row.copied_at.toISOString() } : null,
  };
}

export async function baseDataOf(repo: string, app: string) {
  return getDb().selectFrom('base_data').selectAll().where('repo', '=', repo).where('app', '=', app).executeTakeFirst();
}

async function mainSha(): Promise<string> {
  const { stdout } = await host().exec('git', ['rev-parse', `${mainRef()}^{commit}`], { cwd: activeRepo().productRepoPath });

  return stdout.trim();
}

// A preview came up without a copy to start from. Not when the main branch,
// as it is now, already failed to make one: the next commit may fix it, and a
// person can ask for it. Never throws: the preview is up.
export async function wantBaseData(app: string): Promise<void> {
  const repo = activeRepo().productRepo;
  try {
    if (await lockOf(app).busy()) return;

    const last = await baseDataOf(repo, app);
    if (last?.status === 'failed' && last.tried_sha === (await mainSha())) return;

    launchBaseData({ repo, app });
  } catch (error) {
    log.error(`datos base de ${app}: no se pudo pedir la copia`, error);
  }
}

// On the active repo, from its worker. False when another one is at it.
export async function makeBaseData({ app, by, refresh }: Omit<BaseDataRequest, 'repo'>): Promise<boolean> {
  const lock = lockOf(app);
  // One a person asked for goes after the one under way, which may be from the
  // manifest before.
  if (!(await (refresh ? lock.wait({ intervalMs: 2_000, timeoutMs: TURN_MS }) : lock.acquire()))) return false;

  try {
    // It's one more app up while it lasts: it waits for its place.
    const turn = await takeAppTurn(`datos base de ${app}`, { timeoutMs: TURN_MS });
    if (!turn) {
      log.info(`datos base de ${app}: no hubo lugar para levantar su base, se intenta con la próxima preview`);
      if (refresh)
        await ended(activeRepo().productRepo, app, {
          status: 'failed',
          error: 'No hubo lugar: hay demasiadas aplicaciones arriba. Se puede volver a intentar.',
        });

      return false;
    }

    try {
      await build(app, by, refresh);
    } finally {
      await turn.release();
    }

    return true;
  } finally {
    await lock.release();
  }
}

async function build(app: string, by?: string, refresh?: boolean): Promise<void> {
  const repo = activeRepo().productRepo;
  const dir = join(activeRepo().worktreeBasePath, `base-data-${app}`);
  await started(repo, app, by);
  let sha: string | null = null;
  try {
    await ensureAppWorktree(app, mainRef(), dir);
    sha = await mainSha();
    const manifest = (await manifestAt(mainRef()))?.raw;
    const as = await checkoutAgent(dir);
    const { made, steps } = await buildBaseCopy(dir, app, { sha, ...(manifest ? { manifest } : {}), ...(as ? { as } : {}), ...(refresh ? { refresh } : {}) });
    await ended(repo, app, {
      status: 'ready',
      tried_sha: sha,
      error: null,
      ...(made ? { steps: JSON.stringify(steps), sha, copied_at: sql`now()` } : {}),
    });
    log.info(`datos base de ${app}: ${made ? `copia nueva desde ${sha.slice(0, 7)}` : 'ya había una copia'}`);
  } catch (error) {
    const { output = '' } = error as { output?: string };
    const said = maskCredentials([(error as Error).message, output.trim()].filter(Boolean).join('\n\n')).slice(0, 6_000);
    await ended(repo, app, { status: 'failed', tried_sha: sha, error: said });
    throw error;
  } finally {
    await removeAppCheckout(dir, 'base-data').catch((error) => log.error(`datos base de ${app}: no se pudo borrar su checkout`, error));
  }
}

async function started(repo: string, app: string, by?: string): Promise<void> {
  const values = { status: 'building' as const, requested_by: by ?? null };
  await getDb()
    .insertInto('base_data')
    .values({ repo, app, ...values })
    .onConflict((oc) => oc.columns(['repo', 'app']).doUpdateSet({ ...values, error: null, started_at: sql`now()`, finished_at: null }))
    .execute();
}

async function ended(repo: string, app: string, values: Record<string, unknown>): Promise<void> {
  await getDb()
    .updateTable('base_data')
    .set({ ...values, finished_at: sql`now()` })
    .where('repo', '=', repo)
    .where('app', '=', app)
    .execute();
}
