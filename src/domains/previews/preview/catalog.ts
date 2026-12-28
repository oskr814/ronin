import { basename, join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { agentUsersOn } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { snapshotStack, type SnapshotStack } from '@domains/runtime/app.js';
import type { AppSession } from '@domains/runtime/types.js';
import { stackApp } from '@domains/runtime/services.js';
import { previewTask, type PreviewTask } from '../prompts.js';
import { parseSeedCatalog, readSeedCatalog, saveSeedCatalog, seedCatalogPath } from '../seed-catalog.js';
import { later } from './later.js';
import { withOutputDir } from './output.js';

type CatalogTask = Extract<PreviewTask, { type: 'preview-seed-catalog' }>;
// What the agent works on.
type Where = Pick<CatalogTask, 'baseUrl' | 'services' | 'app' | 'apart'>;

// What the base seed has, from the catalog for its hash (seed-catalog.ts).
// With none yet, an agent writes it. When ronin has a copy of that data (the
// manifest's `snapshot`), later, from the copy, and this preview's data is
// prepared without it (#1566): the agent took over four minutes, more than
// what the catalog saves a single preview. Without a copy the only base seed
// there is is this preview's, so it goes before anything else touches it.
// Null when there's none: the data is prepared as without a catalog. `here`:
// the preview's own app.
export async function seedCatalog(prNumber: number, sha: string, session: AppSession, here: () => Promise<Where>): Promise<string | null> {
  try {
    const path = await seedCatalogPath(sha, session.appName, session.app);
    const existing = await readSeedCatalog(path);
    if (existing) {
      log.info(`preview pull request #${prNumber}: catálogo de seeds ${path}`);
      return existing;
    }

    const open = await snapshotStack(session).catch(
      (error) => (log.error(`preview pull request #${prNumber}: no se pudo leer la copia de los datos`, error), null),
    );
    if (open) {
      log.info(`preview pull request #${prNumber}: sin catálogo de seeds, se escribe después, sobre una copia de los datos`);
      later(() => writeApart(prNumber, sha, session, path, open));

      return null;
    }

    return await writeCatalog(prNumber, sha, session, path, await here());
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo leer ni escribir el catálogo de seeds`, error);
    return null;
  }
}

// One at a time per catalog: another preview with the same seeds leaves it
// to whoever started. Never fails: the next preview without it tries again.
async function writeApart(prNumber: number, sha: string, session: AppSession, path: string, open: () => Promise<SnapshotStack>): Promise<void> {
  const name = `seed-catalog-${session.appName}-${basename(path, '.yaml')}`;
  const lock = worktreeLock(name);
  if (!(await lock.acquire())) return;

  let stack: SnapshotStack | null = null;
  try {
    if (await readSeedCatalog(path)) return;

    stack = await open();
    await writeCatalog(prNumber, sha, session, path, {
      app: stackApp(stack),
      apart: {
        services: stack.services,
        // The workshop may move to another commit, or go, meanwhile.
        ...(agentUsersOn() ? { clone: { sha, dir: join(activeRepo().worktreeBasePath, `agent-${name}`) } } : {}),
      },
    });
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo escribir el catálogo de seeds`, error);
  } finally {
    await stack?.close();
    await lock.release();
  }
}

async function writeCatalog(prNumber: number, sha: string, session: AppSession, path: string, where: Where): Promise<string> {
  const catalog = await withOutputDir(prNumber, 'catalog', async (out) => {
    const outputPath = join(out, 'seed-catalog.yaml');
    await runAgentTask(
      previewTask({
        type: 'preview-seed-catalog',
        prNumber,
        appName: session.appName,
        appPath: session.app.path,
        checkoutDir: session.dir,
        outputPath,
        users: session.app.users,
        ...where,
      }),
    );
    return parseSeedCatalog(await host().fs.readFile(outputPath, 'utf8'));
  });
  await saveSeedCatalog(
    path,
    catalog,
    `${activeRepo().productRepo} · ${session.appName}: lo que traen los seeds base.\nLo escribió ronin en la preview del pull request #${prNumber} (${sha.slice(0, 7)}), ${new Date().toISOString()}.`,
  );
  log.info(`preview pull request #${prNumber}: catálogo de seeds nuevo en ${path}`);

  return catalog;
}
