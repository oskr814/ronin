import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveCheckout } from './live-checkout.js';
import { copyWorkshop, photoToCopy } from './workshop-copy.js';

// On real clones, as the workshop's and the conversation's are: --shared, of ronin's own.

describe("a copy of a branch's workshop", () => {
  let root: string;
  let workshop: LiveCheckout;
  let copy: LiveCheckout;

  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (c: LiveCheckout, path: string, text: string) => writeFileSync(join(c.dir, path), text);
  const read = (c: LiveCheckout, path: string) => readFileSync(join(c.dir, path), 'utf8');
  const clone = (repo: string, name: string): LiveCheckout => {
    execFileSync('git', ['clone', '--quiet', '--shared', repo, join(root, name)]);
    git(join(root, name), 'checkout', '--quiet', '--detach');

    return { dir: join(root, name), repo, user: null };
  };
  const sync = async () => copyWorkshop(workshop, copy, await photoToCopy(workshop));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ronin-copia-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '--quiet', '-b', 'main');
    writeFileSync(join(repo, 'cart.ts'), 'base\n');
    writeFileSync(join(repo, 'old.ts'), 'viejo\n');
    writeFileSync(join(repo, '.gitignore'), 'deps/\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '--quiet', '-m', 'base');
    [workshop, copy] = [clone(repo, 'taller'), clone(repo, 'copia')];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('has its unsent commits and what is being written, as changes not committed', async () => {
    write(workshop, 'cart.ts', 'con commit\n');
    git(workshop.dir, 'commit', '--quiet', '-am', 'sin enviar');
    write(workshop, 'cart.ts', 'a medias\n');
    write(workshop, 'nuevo.ts', 'nuevo\n');
    rmSync(join(workshop.dir, 'old.ts'));
    const before = git(workshop.dir, 'status', '--porcelain');

    await sync();

    expect(git(copy.dir, 'rev-parse', 'HEAD')).toBe(git(workshop.dir, 'rev-parse', 'HEAD'));
    expect(git(copy.dir, 'log', '-1', '--format=%s')).toBe('sin enviar');
    expect(git(copy.dir, 'status', '--porcelain')).toBe(before);
    expect([read(copy, 'cart.ts'), read(copy, 'nuevo.ts'), existsSync(join(copy.dir, 'old.ts'))]).toEqual(['a medias\n', 'nuevo\n', false]);
  });

  it('leaves the workshop as it was, whatever is done in the copy, and drops that on the next one', async () => {
    await sync();
    write(copy, 'cart.ts', 'de una prueba\n');
    write(copy, 'suelto.txt', 'x');
    git(copy.dir, 'commit', '--quiet', '-am', 'mío');
    mkdirSync(join(copy.dir, 'deps'));
    write(copy, 'deps/lib.js', 'instalada');

    const untouched = git(workshop.dir, 'status', '--porcelain');
    await sync();

    expect(untouched).toBe('');
    expect(read(workshop, 'cart.ts')).toBe('base\n');
    expect(git(workshop.dir, 'for-each-ref', 'refs/ronin')).toBe('');
    expect(git(copy.dir, 'rev-parse', 'HEAD')).toBe(git(workshop.dir, 'rev-parse', 'HEAD'));
    expect(git(copy.dir, 'status', '--porcelain')).toBe('');
    // What git ignores stays: its dependencies aren't installed again.
    expect(existsSync(join(copy.dir, 'deps/lib.js'))).toBe(true);
  });

  it('keeps what a run has staged staged, and what is not committed out of the shared repo', async () => {
    write(workshop, 'cart.ts', 'preparado\n');
    git(workshop.dir, 'add', 'cart.ts');

    const photo = await photoToCopy(workshop);
    await copyWorkshop(workshop, copy, photo);

    expect(git(workshop.dir, 'diff', '--cached', '--name-only')).toBe('cart.ts');
    expect(() => git(workshop.repo, 'cat-file', '-e', photo.tree)).toThrow();
  });
});
