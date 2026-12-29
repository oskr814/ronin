import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
const config = {
  githubLogin: 'ronin-agent',
  previewReservationsDir: '/nonexistent',
  previewPrepareData: false,
  previewMaxPerWorkspace: 2,
  appsMaxUp: 4,
  connectionsKey: 'clave-de-prueba',
};
vi.mock('@platform/config/config.js', () => ({ config }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));

let root: string;
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'acme/product', productRepoPath: join(root, 'repo'), worktreeBasePath: join(root, 'wt') }),
}));
const appRerun = vi.fn();
vi.mock('@domains/runtime/app.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appRerun: (...args: unknown[]) => appRerun(...args),
}));

vi.mock('@platform/agents/workshop.js', () => ({ markWorkshopApp: vi.fn(), refreshWorkshop: async () => true }));
// The workshop, brought to the PR's head; or left where it is while a run works in it.
let runWorking = false;
vi.mock('../preview/checkout.js', () => ({
  previewCheckout: async (_pr: number, pr: { headSha: string }) => {
    if (!runWorking) git(previewDir(), 'checkout', '-q', '--detach', pr.headSha);
    return { dir: previewDir(), sha: git(previewDir(), 'rev-parse', 'HEAD'), moved: !runWorking };
  },
}));

const { adjustPreviewData, alreadyUp, planInPlaceUpdate, reloadPreviewVars, renderPreviewUpdated, resumePreview, updatePreview } =
  await import('../preview.js');
const { readPreviewOf, writePreview } = await import('../preview/state.js');
const { changePreviewVars } = await import('@domains/runtime/preview-vars.js');

const manifest = (commands: object[]) =>
  JSON.stringify({ compose: {}, install: [{ run: 'pnpm install' }], commands, apps: [{ run: 'vite', url: 'http://localhost:5173', alias: 'web' }] }, null, 2);

const COMPOSE = expect.objectContaining({ compose: 'up' });
const WEB = ['web', 'web responde'];
const named = (...names: string[]) => names.map((name) => expect.objectContaining({ name }));
const MANIFEST = manifest([{ run: 'pnpm migrate', data: true }]);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
}

async function commit(files: Record<string, string>, message: string): Promise<string> {
  const repo = join(root, 'repo');
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(repo, path, '..'), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
}

// The PR's new head, pushed where planInPlaceUpdate fetches it from.
async function pushPr(files: Record<string, string>): Promise<string> {
  const sha = await commit(files, 'pr');
  git(join(root, 'repo'), 'push', '-q', 'origin', `${sha}:refs/pull/7/head`);
  return sha;
}

let first: string;
const previewDir = () => join(root, 'wt', 'workshop-pr');
const stateOf = async () => (await readPreviewOf(7))!;

let drop: () => Promise<void> = async () => {};
beforeAll(async () => {
  if (!TEST_DATABASE_URL) return;
  let made: Db;
  ({ db: made, drop } = await testDb());
  db = made;
});
afterAll(async () => drop());

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'preview-update-'));
  config.previewPrepareData = false;
  runWorking = false;
  runAgentTask.mockReset();
  appRerun.mockReset().mockImplementation(async (dir: string, app: unknown) => ({
    appName: 'web',
    app,
    dir,
    baseUrl: 'http://127.0.0.1:5173',
    ctx: { port: {} },
    stateDir: join(dir, '.ronin-app'),
  }));
  git(root, 'init', '-q', '--bare', 'origin.git');
  git(root, 'init', '-q', '-b', 'main', 'repo');
  git(join(root, 'repo'), 'remote', 'add', 'origin', join(root, 'origin.git'));
  first = await commit({ 'ronin.app.json': MANIFEST, 'pnpm-lock.yaml': 'a', 'apps/web/page.tsx': 'a' }, 'base');
  git(join(root, 'repo'), 'push', '-q', 'origin', 'main');
  git(join(root, 'repo'), 'worktree', 'add', '-q', '--detach', previewDir(), first);
  // What appUp's excludeFromGit leaves, so prepareData's `git clean` keeps the state.
  await writeFile(join(root, 'repo', '.git', 'info', 'exclude'), '.ronin-app/\n');
  await mkdir(join(previewDir(), '.ronin-app'), { recursive: true });
  await writeFile(join(previewDir(), '.ronin-app', 'preview-manifest.json'), MANIFEST);
  await db!.deleteFrom('pr_previews').execute();
  await writePreview({
    prNumber: 7,
    status: 'up',
    dir: previewDir(),
    appName: 'web',
    sha: first,
    url: 'https://h:20001',
    startedAt: '2026-10-19T10:00:00.000Z',
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const head = (sha: string) => ({ base: 'main', branch: 'pr', headSha: sha, title: 't', body: '', state: 'open', fromFork: false }) as never;

describe('planInPlaceUpdate', () => {
  it('moves the checkout and picks the steps the new commit touches', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b', 'apps/web/page.tsx': 'b' });
    const plan = await planInPlaceUpdate(7, { sha: first, appName: 'web', dir: previewDir() }, head(sha));
    expect(plan).toEqual({ app: expect.anything(), steps: named('pnpm install', ...WEB), sha: expect.any(String) });
    expect(git(previewDir(), 'rev-parse', 'HEAD')).toBe(sha);
  });

  it('runs no step when only code the dev servers reload changed', async () => {
    const sha = await pushPr({ 'apps/web/page.tsx': 'b' });
    expect(await planInPlaceUpdate(7, { sha: first, appName: 'web', dir: previewDir() }, head(sha))).toEqual({
      app: expect.anything(),
      steps: [],
      sha: expect.any(String),
    });
  });

  it("can't follow in place when the PR changes the manifest it came up with", async () => {
    const sha = await pushPr({ 'ronin.app.json': manifest([]) });
    expect(await planInPlaceUpdate(7, { sha: first, appName: 'web', dir: previewDir() }, head(sha))).toEqual({ reason: 'cambió el ronin.app.json' });
  });

  // #1586: it came up with some of the apps, and keeps the manifest with only those.
  it('follows one brought up with some apps, unless their part of the manifest changes', async () => {
    const withPanel = (run: string) => {
      const own = JSON.parse(MANIFEST) as { apps: Array<Record<string, unknown>> };
      const panel = { alias: 'panel', run, url: 'http://localhost:9009', needs: [own.apps[0]!.alias] };

      return JSON.stringify({ ...own, apps: [...own.apps, panel] });
    };
    const { manifestWith } = await import('@domains/runtime/apps-up.js');
    const chosen = [(JSON.parse(MANIFEST) as { apps: Array<{ alias: string }> }).apps[0]!.alias];
    const state = { sha: first, appName: chosen[0]!, dir: previewDir(), chosen };
    await writeFile(join(previewDir(), '.ronin-app', 'preview-manifest.json'), manifestWith(withPanel('npm run panel'), chosen));

    const other = await planInPlaceUpdate(7, state, head(await pushPr({ 'ronin.app.json': withPanel('npm run otro') })));
    const own = await planInPlaceUpdate(7, state, head(await pushPr({ 'ronin.app.json': manifest([]) })));

    expect(other).not.toHaveProperty('reason');
    expect(own).toEqual({ reason: 'cambió el ronin.app.json' });
  });

  it('still compares after a force-push that rewrote the history', async () => {
    const repo = join(root, 'repo');
    git(repo, 'checkout', '-q', '-b', 'pr', first);
    const rewritten = await commit({ 'apps/api/migrations/2-x.sql': 'x' }, 'rewritten');
    git(repo, 'push', '-q', '--force', 'origin', `${rewritten}:refs/pull/7/head`);
    expect(await planInPlaceUpdate(7, { sha: first, appName: 'web', dir: previewDir() }, head(rewritten))).toEqual({
      app: expect.anything(),
      steps: named('pnpm migrate'),
      sha: expect.any(String),
    });
  });
});

describe('updatePreview', () => {
  it('reruns the steps in place and keeps the URL and the TTL count', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });
    const update = await updatePreview(7, head(sha));
    expect(update).toEqual({ kind: 'in-place', from: first, sha, url: 'https://h:20001', rerun: ['pnpm install', ...WEB] });
    expect(appRerun).toHaveBeenCalledWith(previewDir(), expect.anything(), named('pnpm install', ...WEB), {});
    const state = await stateOf();
    expect(state).toMatchObject({ sha, startedAt: '2026-10-19T10:00:00.000Z' });
    expect(state.held).toBeUndefined();
    expect(state.updatedAt).toEqual(expect.any(String));
  });

  it('keeps what its check found, on the commit it was checked, and forgets the services that went down', async () => {
    const check = { problems: ['El login no funcionó.'], sha: first };
    await writePreview({ ...(await stateOf()), check, crashed: [{ service: 'api', exitCode: 1, oom: false, at: '', again: true }] });

    await updatePreview(7, head(await pushPr({ 'pnpm-lock.yaml': 'b' })));

    const state = await stateOf();
    expect(state.check).toEqual(check);
    expect(state.crashed).toBeUndefined();
  });

  it('does nothing when the preview is already on the head', async () => {
    expect(await updatePreview(7, head(first))).toEqual({ kind: 'current' });
    expect(appRerun).not.toHaveBeenCalled();
  });

  it('never brings it up from scratch: it stays as it is and says why', async () => {
    const sha = await pushPr({ 'ronin.app.json': manifest([]) });

    const update = await updatePreview(7, head(sha));

    expect(update).toEqual({ kind: 'held', from: first, sha, reason: 'cambió el ronin.app.json' });
    expect(appRerun).not.toHaveBeenCalled();
    expect(await stateOf()).toMatchObject({ sha: first, held: { sha, reason: 'cambió el ronin.app.json' } });
  });

  it('stays as it is when a step fails again', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });
    appRerun.mockRejectedValueOnce(new Error('pnpm install falló'));

    const update = await updatePreview(7, head(sha));

    expect(update).toEqual({ kind: 'held', from: first, sha, reason: 'pnpm install falló' });
    expect(await stateOf()).toMatchObject({ sha: first, held: { sha } });
  });

  it('keeps how long its steps took, and until the app answered again', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });
    const steps = [
      { step: 'dependencias', ms: 12_000, outcome: 'ran' },
      { step: 'web', ms: 0, outcome: 'skipped' },
      { step: 'baseUrl', ms: 2_000, outcome: 'ran' },
    ];
    appRerun.mockImplementationOnce(async (dir: string, app: unknown) => ({ appName: 'web', app, dir, baseUrl: '', ctx: {}, stateDir: dir, steps }));

    await updatePreview(7, head(sha));

    expect((await stateOf()).timings).toEqual({ kind: 'update', at: expect.any(String), steps, urlMs: expect.any(Number) });
  });

  it('keeps how far its steps got when one failed', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });
    const steps = [{ step: 'dependencias', ms: 30_000, outcome: 'failed' }];
    appRerun.mockRejectedValueOnce(Object.assign(new Error('pnpm install falló'), { stepTimings: steps }));

    await updatePreview(7, head(sha));

    expect((await stateOf()).timings).toEqual({ kind: 'update', at: expect.any(String), steps });
  });

  it('follows a later commit and forgets the one it held on', async () => {
    await writePreview({ ...(await stateOf()), held: { sha: 'viejo', reason: 'x' } });
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });

    await updatePreview(7, head(sha));

    const state = await stateOf();
    expect(state).toMatchObject({ sha });
    expect(state.held).toBeUndefined();
  });

  it('is null for a PR without a preview up', async () => {
    await db!.deleteFrom('pr_previews').execute();
    expect(await updatePreview(7, head(first))).toBeNull();
  });

  it('waits while a run works in the workshop: its push moves the preview later', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });
    runWorking = true;

    const update = await updatePreview(7, head(sha));

    expect(update).toEqual({ kind: 'current' });
    expect(appRerun).not.toHaveBeenCalled();
    expect(await stateOf()).toMatchObject({ sha: first });
    expect((await stateOf()).held).toBeUndefined();
  });

  it("stays as it is while the workshop holds the companion's changes, a commit only it has", async () => {
    git(join(root, 'repo'), 'worktree', 'remove', '--force', previewDir());
    git(root, 'clone', '-q', join(root, 'origin.git'), previewDir());
    await writeFile(join(previewDir(), 'docs.md'), 'pendiente');
    git(previewDir(), 'add', '-A');
    git(previewDir(), 'commit', '-qm', 'cambio del compañero');
    const pending = git(previewDir(), 'rev-parse', 'HEAD');
    await mkdir(join(previewDir(), '.ronin-app'), { recursive: true });
    await writeFile(join(previewDir(), '.ronin-app', 'preview-manifest.json'), MANIFEST);
    await writePreview({ ...(await stateOf()), sha: pending });
    runWorking = true;

    const update = await updatePreview(7, head(first));

    expect(update).toEqual({ kind: 'current' });
    expect(appRerun).not.toHaveBeenCalled();
    expect(await stateOf()).toMatchObject({ sha: pending });
    expect((await stateOf()).held).toBeUndefined();
  });
});

describe('resumePreview', () => {
  beforeEach(async () => {
    await writePreview({ ...(await stateOf()), status: 'paused', pausedAt: '2026-10-19T11:00:00.000Z', pausedBy: 'ttl' });
  });

  it('starts the stack and its processes again, with its data, on the same commit', async () => {
    const result = await resumePreview(7, head(first));

    expect(appRerun).toHaveBeenCalledWith(previewDir(), expect.anything(), [COMPOSE, ...named(...WEB)], {});
    expect(result).toMatchObject({ appName: 'web', sha: first, url: 'https://h:20001' });
    const state = await stateOf();
    expect(state).toMatchObject({ status: 'up', sha: first });
    expect(state.pausedAt).toBeUndefined();
    expect(state.startedAt).not.toBe('2026-10-19T10:00:00.000Z');
  });

  it('comes back at the head, running again what the commits since touched', async () => {
    const sha = await pushPr({ 'pnpm-lock.yaml': 'b' });

    const result = await resumePreview(7, head(sha));

    expect(appRerun).toHaveBeenCalledWith(previewDir(), expect.anything(), [COMPOSE, ...named('pnpm install', ...WEB)], {});
    expect(result).toMatchObject({ sha });
    expect(await stateOf()).toMatchObject({ status: 'up', sha });
  });

  it('is null for a preview that is not paused', async () => {
    await writePreview({ ...(await stateOf()), status: 'up' });

    expect(await resumePreview(7, head(first))).toBeNull();
  });
});

describe('updatePreview — data', () => {
  const previous = { preparado: ['Cliente demo con 30 catálogos'], noPreparado: [] };

  beforeEach(() => {
    config.previewPrepareData = true;
  });

  // #1586: what a new commit needs is asked in the chat.
  it('keeps the data it had, without asking any agent', async () => {
    // Arrange
    await writePreview({ ...(await stateOf()), data: previous });
    const sha = await pushPr({ 'apps/web/page.tsx': 'b' });

    // Act
    const update = await updatePreview(7, head(sha));

    // Assert
    expect(update).toEqual({ kind: 'in-place', from: first, sha, url: 'https://h:20001', rerun: [] });
    expect(runAgentTask).not.toHaveBeenCalled();
    expect((await stateOf()).data).toEqual(previous);
  });
});

// #1073: what's asked of the data of a preview up, on the stack it has.
describe('adjustPreviewData', () => {
  const before = { preparado: ['Invitado pendiente'], noPreparado: ['Un cliente sin email'] };
  const ask = (text = 'el invitado va en la sucursal norte') => adjustPreviewData(7, head(first), text);

  beforeEach(async () => {
    await writePreview({ ...(await stateOf()), data: before });
  });

  it('corrects the data it has with the stack, without running any step of the app', async () => {
    // Arrange
    const answer = { ajustado: ['Pasé el invitado a la sucursal norte'], preparado: ['Invitado pendiente en la sucursal norte'], noPreparado: [] };
    runAgentTask.mockImplementationOnce(async () => {
      expect((await stateOf()).preparing).toBe(true);

      return JSON.stringify(answer);
    });

    // Act
    const data = await ask();

    // Assert
    expect(appRerun).toHaveBeenCalledExactlyOnceWith(previewDir(), expect.anything(), [], {});
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({
      type: 'prepare-preview-data',
      adjust: 'el invitado va en la sucursal norte',
      previous: before,
      app: { exec: expect.any(Function) },
    });
    expect(data).toEqual(answer);
    const kept = { preparado: answer.preparado, noPreparado: [] };
    expect(await stateOf()).toMatchObject({ sha: first, data: kept });
    expect((await stateOf()).preparing).toBeUndefined();
  });

  it('keeps the data it had when the run fails', async () => {
    // Arrange
    runAgentTask.mockRejectedValueOnce(new Error('se acabó el tiempo'));

    // Act
    const data = await ask();

    // Assert
    expect(data).toEqual({ error: 'se acabó el tiempo' });
    expect((await stateOf()).data).toEqual(before);
    expect((await stateOf()).preparing).toBeUndefined();
  });

  it('is null when the preview is not up', async () => {
    // Arrange
    await writePreview({ ...(await stateOf()), status: 'paused' });

    // Act
    const data = await ask();

    // Assert
    expect(data).toBeNull();
    expect(runAgentTask).not.toHaveBeenCalled();
  });
});

describe('alreadyUp (#1073)', () => {
  const state = async () => ({ ...(await stateOf()), args: 'web\n\nun pedido vencido' });

  it('is a preview asked again while up on the same commit', async () => {
    expect(alreadyUp(await state(), first)).toBe(true);
    expect(alreadyUp(await state(), first, 'web\n\nun pedido vencido')).toBe(true);
  });

  it('is not one to bring up to date, paused, or asked for something else', async () => {
    const up = await state();

    expect(alreadyUp(null, first)).toBe(false);
    expect(alreadyUp({ ...up, status: 'paused' }, first)).toBe(false);
    expect(alreadyUp(up, 'bbbbbbb')).toBe(false);
    expect(alreadyUp({ ...up, held: { sha: 'bbbbbbb', reason: 'cambió el compose' } }, first)).toBe(false);
    expect(alreadyUp(up, first, 'admin')).toBe(false);
  });
});

describe('renderPreviewUpdated', () => {
  it('names the commits and what ran again', () => {
    const body = renderPreviewUpdated({ kind: 'in-place', from: 'aaaaaaa111', sha: 'bbbbbbb222', url: 'https://h:1', rerun: ['dependencias', 'api'] });
    expect(body).toContain('`aaaaaaa` → `bbbbbbb`');
    expect(body).toContain('Volví a correr: *dependencias*, *api*.');
  });

  it('says nothing when the dev servers took the commit on their own', () => {
    expect(renderPreviewUpdated({ kind: 'in-place', from: 'a', sha: 'b', url: 'u', rerun: [] })).toBeNull();
  });

  it('gives the reason it stayed as it is, and how to bring it up to date', () => {
    const body = renderPreviewUpdated({ kind: 'held', from: 'aaaaaaa111', sha: 'bbbbbbb222', reason: 'cambió el ronin.app.json' });

    expect(body).toContain('no siguió al commit nuevo (`aaaaaaa` → `bbbbbbb`) porque cambió el ronin.app.json');
    expect(body).toContain('levantar de cero desde Acciones');
  });
});

describe('reloadPreviewVars (#1162)', () => {
  it('starts its processes again with the new variables, once, without its seeds', async () => {
    // Arrange
    await changePreviewVars(7, { set: [{ name: 'API_TOKEN', value: 'valor-reconocible' }], remove: [] }, 'ana-dev');
    await writePreview({ ...(await stateOf()), crashed: [{ service: 'api', exitCode: 1, oom: false, at: '', again: true }] });

    // Act
    const reloaded = await reloadPreviewVars(7);
    const again = await reloadPreviewVars(7);

    // Assert
    expect([reloaded, again]).toEqual([true, false]);
    expect(appRerun).toHaveBeenCalledTimes(1);
    expect(appRerun).toHaveBeenCalledWith(previewDir(), expect.anything(), [COMPOSE, ...named(...WEB)], { API_TOKEN: 'valor-reconocible' });
    expect(JSON.stringify(await stateOf())).not.toContain('valor-reconocible');
    expect((await stateOf()).crashed).toBeUndefined();
  });
});
