import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let repo = '';
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: repo }) }));

const { sameCodeMoved } = await import('./product-git.js');

const IDENTITY = ['-c', 'user.name=ana', '-c', 'user.email=ana@example.com', '-c', 'commit.gpgsign=false'];
const git = (...args: string[]) => execFileSync('git', [...IDENTITY, ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const LINES = Array.from({ length: 30 }, (_, i) => `linea ${i}`);

function commit(file: string, text: string): string {
  writeFileSync(join(repo, file), text);
  git('add', '-A');
  git('commit', '-qm', file);

  return git('rev-parse', 'HEAD');
}

// What origin/main is at, as the last fetch left it.
const baseMoves = (sha: string) => git('update-ref', 'refs/remotes/origin/main', sha);
const withLine = (at: number, text: string) => LINES.map((l, i) => (i === at ? text : l)).join('\n');

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'ronin-same-code-'));
  git('init', '-q', '-b', 'main');
  baseMoves(commit('total.ts', LINES.join('\n')));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('sameCodeMoved', () => {
  // A change approved on its branch, with main going on meanwhile.
  function approvedAndBaseMoved(): string {
    git('checkout', '-qb', 'cambio');
    const seen = commit('total.ts', withLine(3, 'el total'));
    git('checkout', '-q', 'main');
    baseMoves(commit('otro.ts', 'otra cosa'));
    git('checkout', '-q', 'cambio');

    return seen;
  }

  it('is the same after a rebase, or with the base merged in', async () => {
    const seen = approvedAndBaseMoved();
    git('merge', '-q', '--no-edit', 'main');
    const merged = git('rev-parse', 'HEAD');
    git('reset', '-q', '--hard', seen);
    git('rebase', '-q', 'main');
    const rebased = git('rev-parse', 'HEAD');

    expect(rebased).not.toBe(seen);
    expect([await sameCodeMoved(seen, merged, 'main'), await sameCodeMoved(seen, rebased, 'main')]).toEqual([true, true]);
  });

  it('is not with a change of its own, on top or slipped into the merge', async () => {
    const seen = approvedAndBaseMoved();
    const onTop = commit('nuevo.ts', 'algo más');
    git('reset', '-q', '--hard', seen);
    git('merge', '-q', '--no-commit', 'main');
    const slipped = commit('otro.ts', 'otra cosa, y algo más');

    expect([await sameCodeMoved(seen, onTop, 'main'), await sameCodeMoved(seen, slipped, 'main')]).toEqual([false, false]);
  });

  it('is not when the same lines go somewhere else', async () => {
    git('checkout', '-qb', 'cambio');
    const seen = commit('total.ts', withLine(3, 'el total'));
    git('reset', '-q', '--hard', 'main');
    const elsewhere = commit('total.ts', withLine(20, 'el total'));

    expect(await sameCodeMoved(seen, elsewhere, 'main')).toBe(false);
  });

  it('is not in doubt: a conflict someone resolved, or a commit that is gone', async () => {
    git('checkout', '-qb', 'cambio');
    const seen = commit('total.ts', withLine(3, 'el total'));
    git('checkout', '-q', 'main');
    baseMoves(commit('total.ts', withLine(3, 'la suma')));
    const resolved = commit('total.ts', withLine(3, 'el total'));

    expect([await sameCodeMoved(seen, resolved, 'main'), await sameCodeMoved('f'.repeat(40), resolved, 'main')]).toEqual([false, false]);
  });
});
