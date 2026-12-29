import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { loadAppDefinition, manifestAt, manifestIn, repoAppPaths, storedManifest } from '../manifest.js';

// Where a repo's manifest comes from: its own ronin.app.json (#1586), or
// the one ronin keeps for it (#925). One of the format before doesn't count.

const app = (path: string) => JSON.stringify({ apps: [{ run: `cd ${path} && npm run dev`, url: 'http://localhost:3000', alias: 'web' }] });
const OLD = JSON.stringify({ apps: { web: { path: 'repo/web', steps: [{ start: 'npm run dev', name: 'web' }] } } });
const STORED = { text: app('ronin/web'), by: 'jefa', at: '2026-12-09T14:02:00.000Z' };

let dir: string;
let withFile: string;
let withoutFile: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-manifest-source-'));
  withFile = join(dir, 'with');
  withoutFile = join(dir, 'without');
  for (const repo of [withFile, withoutFile]) {
    execFileSync('mkdir', ['-p', repo]);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'test');
    await writeFile(join(repo, 'README.md'), 'hola');
    if (repo === withFile) await writeFile(join(repo, 'ronin.app.json'), OLD);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  }
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const entry = (productRepoPath: string, stored = true): RepoEntry => ({
  productRepo: 'northwind/shoppingcart',
  productRepoPath,
  worktreeBaseRef: 'main',
  ...(stored ? { appManifest: STORED } : {}),
});

describe('the manifest of a repo', () => {
  it("is ronin's when the repo's is of the format before", async () => {
    const repo = entry(withFile);

    const [at, inDir, paths] = await Promise.all([manifestAt('main', repo), manifestIn(withFile, repo), repoAppPaths(repo)]);

    expect(at).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(inDir).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(paths).toEqual({ web: 'ronin/web' });
  });

  it("of the format before is given when it's all there is, and says so when an app comes up", async () => {
    const repo = entry(withFile, false);

    const [at, inDir, paths] = await Promise.all([manifestAt('main', repo), manifestIn(withFile, repo), repoAppPaths(repo)]);

    expect(at).toEqual({ raw: OLD, from: 'repo' });
    expect(inDir?.from).toBe('repo');
    expect(paths).toEqual({ web: 'repo/web' });
    await expect(withActiveRepo(repo, () => loadAppDefinition(withFile, 'web'))).rejects.toThrow('formato anterior');
  });

  it("is ronin's when the repo has none", async () => {
    const repo = entry(withoutFile);

    const [at, inDir, paths] = await Promise.all([manifestAt('main', repo), manifestIn(withoutFile, repo), repoAppPaths(repo)]);

    expect(at).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(inDir).toEqual({ raw: STORED.text, from: 'ronin' });
    expect(paths).toEqual({ web: 'ronin/web' });
  });

  it('is none when neither has one', async () => {
    const repo = entry(withoutFile, false);

    const [at, paths] = await Promise.all([manifestAt('main', repo), repoAppPaths(repo)]);

    expect(at).toBeNull();
    expect(storedManifest(repo)).toBeNull();
    expect(paths).toEqual({});
  });

  it("is the repo's own, before ronin's, once it has the format of #1586", async () => {
    const dirOf = join(dir, 'simple');
    execFileSync('git', ['clone', '-q', withoutFile, dirOf], { stdio: 'pipe' });
    git(dirOf, 'config', 'user.email', 'test@example.com');
    git(dirOf, 'config', 'user.name', 'test');
    const apps = [
      { run: 'cd ./services/api/ && npm start', url: 'http://localhost:4000' },
      { run: 'npm run dev', url: 'http://localhost:3000', alias: 'web' },
    ];
    await writeFile(join(dirOf, 'ronin.app.json'), JSON.stringify({ apps }));
    git(dirOf, 'add', '.');
    git(dirOf, 'commit', '-q', '-m', 'simple');

    const paths = await repoAppPaths(entry(dirOf));

    expect(paths).toEqual({ 'npm start': 'services/api', web: '' });
  });

  it("is ronin's when the repo's only has `agent` (#1044)", async () => {
    const dirOf = await mkdtemp(join(dir, 'agent-'));
    await writeFile(join(dirOf, 'ronin.app.json'), JSON.stringify({ agent: { setup: { steps: [{ run: 'mise install' }] } } }));

    const found = await manifestIn(dirOf, entry(dirOf));

    expect(found?.from).toBe('ronin');
  });

  it("brings an app up from ronin's in a checkout without the file, the active repo's", async () => {
    const definition = await withActiveRepo(entry(withoutFile), () => loadAppDefinition(withoutFile, 'web'));

    expect(definition.path).toBe('ronin/web');
    await expect(withActiveRepo(entry(withoutFile, false), () => loadAppDefinition(withoutFile, 'web'))).rejects.toThrow('No hay un manifiesto');
  });
});
