import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asAgent } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { headSha, type LiveCheckout } from './live-checkout.js';

// What a branch's workshop has now, in another clone: for an agent that
// reads the branch and runs any command, without the workshop a run may be
// working in. Its unsent commits too, and what a run is writing, as changes
// not committed. Each clone has a user of its own, and neither opens the
// other's: the commits go through a bundle. The workshop's user writes it,
// ronin only carries its bytes, and the copy's user reads it. Not through the
// repo's shared clone, which every run of the repo reads: what isn't
// committed stays between the two.

const REF = 'refs/ronin/copy';

async function git(c: Pick<LiveCheckout, 'dir' | 'user'>, args: string[], env: Record<string, string> = {}): Promise<string> {
  const opts = { cwd: c.dir, maxBuffer: 64 * 1024 * 1024 };
  const { stdout } = await host().exec('git', args, c.user ? asAgent(c.user, { ...opts, env }) : { ...opts, env: { ...process.env, ...env } });

  return stdout.trim();
}

export interface CopyPhoto {
  // The commit its HEAD is on.
  head: string;
  // Its files as they are, but the ignored ones.
  tree: string;
}

// With a copy of its index, whose stats spare reading every file again; its
// own isn't touched, nor locked for the run that's working there.
export async function photoToCopy(from: LiveCheckout): Promise<CopyPhoto> {
  const own = await git(from, ['rev-parse', '--absolute-git-dir']);
  const index = join(own, `ronin-copy-index-${randomBytes(4).toString('hex')}`);
  const as = from.user ? asAgent(from.user, { cwd: from.dir }) : { cwd: from.dir };
  try {
    await host().exec('cp', ['-p', join(own, 'index'), index], as);
    await git(from, ['add', '-A'], { GIT_INDEX_FILE: index });

    return { head: await headSha(from), tree: await git(from, ['write-tree'], { GIT_INDEX_FILE: index }) };
  } finally {
    await host().exec('rm', ['-f', '--', index], as);
  }
}

const AUTHOR = { GIT_AUTHOR_NAME: 'ronin', GIT_AUTHOR_EMAIL: 'ronin@localhost', GIT_COMMITTER_NAME: 'ronin', GIT_COMMITTER_EMAIL: 'ronin@localhost' };

// `to`, as `from` was in the photo: what its commands left goes, but not
// what git ignores (the dependencies it installed).
export async function copyWorkshop(from: LiveCheckout, to: LiveCheckout, { head, tree }: CopyPhoto): Promise<void> {
  const clean = tree === (await git(from, ['rev-parse', `${head}^{tree}`]));
  const sha = clean ? head : await git(from, ['commit-tree', tree, '-p', head, '-m', 'sin commit'], AUTHOR);
  const has = await git(to, ['cat-file', '-e', `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!has) await carry(from, to, sha);

  await git(to, ['checkout', '--quiet', '--force', '--detach', sha]);
  await git(to, ['clean', '--quiet', '-fd']);
  if (!clean) await git(to, ['reset', '--quiet', '--mixed', head]);
}

async function carry(from: LiveCheckout, to: LiveCheckout, sha: string): Promise<void> {
  const ref = `${REF}/${randomBytes(4).toString('hex')}`;
  const opts = { cwd: from.dir, maxBuffer: 512 * 1024 * 1024 };
  // Crossed by the copy's user, who reads only its file.
  const dir = await mkdtemp(join(tmpdir(), 'ronin-copy-'));
  const file = join(dir, 'bundle');
  try {
    await git(from, ['update-ref', ref, sha]);
    const { stdout } = await host().execBuffer(
      'git',
      ['bundle', 'create', '--quiet', '-', ref, '--not', '--remotes=origin'],
      from.user ? asAgent(from.user, opts) : opts,
    );
    await host().fs.writeFile(file, stdout, { mode: 0o600 });
    if (to.user) {
      await host().exec('chown', [`${to.user.uid}:${to.user.gid}`, file]);
      await host().exec('chmod', ['711', dir]);
    }

    await git(to, ['fetch', '--quiet', '--no-tags', file, `+${ref}:${REF}`]);
  } finally {
    await git(from, ['update-ref', '-d', ref]).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}
