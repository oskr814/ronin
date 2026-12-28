import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';

// A preview agent's own output directory: sealed (#257), it writes only
// there, and ronin takes what it needs from it — the files it keeps go next
// to the app's state — before removing it.
export async function withOutputDir<T>(prNumber: number, kind: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = join(activeRepo().worktreeBasePath, 'preview-out', `pr-${prNumber}-${kind}-${Date.now()}`);
  await host().fs.mkdir(dir, { recursive: true });
  try {
    return await run(dir);
  } finally {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
  }
}
