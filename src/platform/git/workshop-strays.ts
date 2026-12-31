import { asAgent } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import type { LiveCheckout } from './live-checkout.js';

// What a turn of the agent changed in a PR's workshop without its editing
// tools (#1561): a command it ran (`node -e`, a codemod, a formatter), which
// nobody tells ronin about. Told by comparing the workshop before and after
// the turn, so what was already there isn't taken for the agent's.

export interface WorkshopPhoto {
  // The tracked files as they were, uncommitted changes included: a commit
  // of no branch, or HEAD when there were none.
  tracked: string;
  // The files git neither tracks nor ignores.
  untracked: string[];
  // Where HEAD was: its commit, and its branch unless detached.
  head: { sha: string; branch: string | null };
}

export interface Strays {
  // Files of the repository, changed or deleted.
  changed: string[];
  // New ones: written by the agent's command, or left by a build.
  created: string[];
}

async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir, maxBuffer: 64 * 1024 * 1024 };
  // The paths as they are: a route's `[id].tsx` isn't a pattern.
  const { stdout } = await host().exec('git', ['--literal-pathspecs', ...args], c.user ? asAgent(c.user, opts) : opts);

  return stdout;
}

const paths = (out: string) => out.split('\0').filter(Boolean);

// `stash create` makes the commit and nothing else: the files, the index and
// the stash list stay as they are.
export async function workshopPhoto(c: LiveCheckout): Promise<WorkshopPhoto> {
  const made = (await git(c, ['stash', 'create'])).trim();
  const head = await headOf(c);

  return {
    tracked: made || head.sha,
    untracked: paths(await git(c, ['ls-files', '--others', '--exclude-standard', '-z'])),
    head,
  };
}

async function headOf(c: LiveCheckout): Promise<WorkshopPhoto['head']> {
  const branch = await git(c, ['symbolic-ref', '--quiet', 'HEAD']).then(
    (out) => out.trim(),
    () => null,
  );

  return { sha: (await git(c, ['rev-parse', 'HEAD'])).trim(), branch };
}

// HEAD where it was before the turn, and nothing in the index: a commit, a
// checkout or a `git add` of the agent's own would leave its change out of
// ronin's commit, or put in it what it says isn't part of it. The files stay.
export async function backToHead(c: LiveCheckout, { head }: WorkshopPhoto): Promise<void> {
  const now = await headOf(c);
  if (now.sha !== head.sha || now.branch !== head.branch) {
    await git(c, ['rebase', '--quit']).catch(() => {});
    if (head.branch) {
      await git(c, ['symbolic-ref', 'HEAD', head.branch]);
      await git(c, ['update-ref', head.branch, head.sha]);
    } else await git(c, ['update-ref', '--no-deref', 'HEAD', head.sha]);
  }

  await git(c, ['reset', '--quiet']);
}

// What changed since `before` that isn't among `edited`, the files (or the
// folders, deleted whole) the agent's tools told of.
export async function straysSince(c: LiveCheckout, before: WorkshopPhoto, edited: Iterable<string>): Promise<Strays> {
  const now = await workshopPhoto(c);
  const told = [...edited];
  const stray = (path: string) => !told.some((e) => path === e || path.startsWith(`${e.replace(/\/$/, '')}/`));
  const known = new Set(before.untracked);

  return {
    changed: paths(await git(c, ['diff', '--name-only', '--no-renames', '-z', before.tracked, now.tracked])).filter(stray),
    created: now.untracked.filter((path) => !known.has(path) && stray(path)),
  };
}

// Those files as `before` has them, and out of the index.
export async function undoStrays(c: LiveCheckout, before: WorkshopPhoto, { changed, created }: Strays): Promise<void> {
  if (changed.length) {
    await git(c, ['restore', `--source=${before.tracked}`, '--worktree', '--', ...changed]);
    await git(c, ['reset', '--quiet', '--', ...changed]);
  }
  if (created.length) await git(c, ['clean', '--quiet', '--force', '--', ...created]);
}
