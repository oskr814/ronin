import { activeRepo } from '../agents/repo-context.js';
import { log } from '../logger.js';
import { host } from '../host/host.js';

// The external review's incremental mode diffs the head against the SHA it
// last reviewed, so that commit has to stay in the product repo's object
// store even after an amend or a force-push leaves it unreachable. A ref
// under refs/ronin/reviewed/ keeps it from `git gc`; normally the object is
// still there anyway, the pin is insurance. See
// docs/DESIGN.md §4.1.
const REVIEWED_PIN_PREFIX = 'refs/ronin/reviewed/';

function productGit(args: string[]) {
  return host().exec('git', args, { cwd: activeRepo().productRepoPath });
}

export async function isCommitAvailable(sha: string): Promise<boolean> {
  return productGit(['cat-file', '-e', `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
}

// Best effort: GitHub serves an unreachable commit by SHA for a while, not
// forever.
export async function fetchCommit(sha: string): Promise<void> {
  await productGit(['fetch', 'origin', sha]).catch(() => {});
}

// The commits asked for, once each: one the host no longer has isn't asked for on every read.
const askedFor = new Set<string>();

// Whether `head` has exactly the code of `seen`, only moved to where its base
// is now: a rebase or the base merged in, without a single change of its own.
// What was seen is put on the base `head` starts from, and the files have to
// come out the same. In doubt (a conflict, a commit that isn't there), no.
export async function sameCodeMoved(seen: string, head: string, base: string): Promise<boolean> {
  if (seen === head) return true;

  try {
    for (const sha of [seen, head]) {
      if (askedFor.has(sha) || (await isCommitAvailable(sha))) continue;
      askedFor.add(sha);
      await fetchCommit(sha);
    }
    const start = (await productGit(['merge-base', `origin/${base}`, head])).stdout.trim();
    const moved = (await productGit(['merge-tree', '--write-tree', start, seen])).stdout.split('\n')[0]!.trim();
    const tree = (await productGit(['rev-parse', `${head}^{tree}`])).stdout.trim();

    return moved !== '' && moved === tree;
  } catch {
    return false;
  }
}

// A PR's head, through refs/pull/<n>/head (see ensureExternalReviewWorktree).
// GitHub sometimes never creates that ref for a PR, though its merge ref and
// its branch are there (Contoso#564): then its head commit, by SHA, which
// GitHub serves while it's reachable.
export async function fetchPrHead(prNumber: number, sha: string): Promise<void> {
  // Already here: a commit ronin staged before publishing it (#1220) has no PR to fetch it from.
  const here = await productGit(['cat-file', '-e', `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (here) return;

  try {
    await productGit(['fetch', 'origin', `pull/${prNumber}/head`]);
  } catch (error) {
    log.info(`pull request #${prNumber}: no pude traer refs/pull/${prNumber}/head; traigo ${sha.slice(0, 7)} por su SHA`);
    await productGit(['fetch', 'origin', sha]).catch(() => {
      throw error;
    });
  }
}

export async function pinReviewedSha(prNumber: number, sha: string): Promise<void> {
  await productGit(['update-ref', `${REVIEWED_PIN_PREFIX}${prNumber}`, sha]);
}

// Drops the pins of PRs that are no longer open. Never throws: a stale pin
// only costs disk.
export async function pruneReviewedPins(openPrNumbers: number[]): Promise<void> {
  try {
    const { stdout } = await productGit(['for-each-ref', '--format=%(refname)', REVIEWED_PIN_PREFIX]);
    const open = new Set(openPrNumbers.map(String));
    for (const ref of stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)) {
      if (open.has(ref.slice(REVIEWED_PIN_PREFIX.length))) continue;
      await productGit(['update-ref', '-d', ref]).catch((error) => log.error(`pruneReviewedPins: no se pudo borrar ${ref}`, error));
    }
  } catch (error) {
    log.error('pruneReviewedPins falló', error);
  }
}
