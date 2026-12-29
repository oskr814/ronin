import { beforeEach, expect, it, vi } from 'vitest';
import type { PreviewChange } from '../preview/change.js';

// The base data of one preview loaded again (#1586).

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const { config } = vi.hoisted(() => ({ config: { previewPrepareData: true } }));
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ fs: { readFile: async () => '{}' } }) }));
let seed: object | undefined;
vi.mock('@domains/runtime/manifest.js', () => ({
  APP_MANIFEST_FILE: 'ronin.app.json',
  parseAppManifest: () => ({ apps: { web: { steps: seed ? [seed] : [] } } }),
}));
const appReseed = vi.fn();
vi.mock('@domains/runtime/app.js', () => ({ appReseed: (...args: unknown[]) => appReseed(...args) }));
vi.mock('@domains/runtime/preview-vars.js', () => ({ readPreviewVars: async () => ({ vars: { A: 'b' }, version: 'v2' }) }));
const prepareData = vi.fn();
vi.mock('../preview/data.js', () => ({ prepareData: (...args: unknown[]) => prepareData(...args) }));
let status = 'up';
const markPrepared = vi.fn();
vi.mock('../preview/state.js', () => ({
  markPrepared: (...args: unknown[]) => markPrepared(...args),
  patchPreview: vi.fn(),
  previewManifestPath: async () => '/m.json',
  readPreviewOf: async () => ({ status, dir: '/w/pr', appName: 'web', instruction: 'un pedido vencido' }),
  recordTimings: vi.fn(),
}));
vi.mock('../preview/watch.js', () => ({ lookAfterData: vi.fn() }));

const { reloadBaseData } = await import('../preview/reseed.js');
const pr = { title: 't', body: 'b', base: 'main', headSha: 'abc', branch: 'x' } as PreviewChange;

beforeEach(() => {
  vi.clearAllMocks();
  [status, seed, config.previewPrepareData] = ['up', { run: 'x', data: true }, true];
  appReseed.mockResolvedValue({ steps: [] });
  prepareData.mockResolvedValue({ preparado: ['Un pedido vencido'], noPreparado: [] });
});

it('seeds with its variables and puts the data of the pull request back on top', async () => {
  const done = await reloadBaseData(7, pr);

  expect(done).toEqual({ kind: 'done', data: { preparado: ['Un pedido vencido'], noPreparado: [] } });
  expect(appReseed).toHaveBeenCalledWith('/w/pr', { steps: [seed] }, { A: 'b' });
  expect(prepareData).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 7, instruction: 'un pedido vencido' }));
});

it('only the base when previews have no data prepared', async () => {
  config.previewPrepareData = false;

  const done = await reloadBaseData(7, pr);

  expect(done).toEqual({ kind: 'done' });
  expect(prepareData).not.toHaveBeenCalled();
});

it('does nothing to one that is not up, or whose manifest has no seed', async () => {
  status = 'paused';
  const paused = await reloadBaseData(7, pr);
  [status, seed] = ['up', undefined];
  const without = await reloadBaseData(7, pr);

  expect([paused.kind, without.kind]).toEqual(['down', 'no-seed']);
  expect(appReseed).not.toHaveBeenCalled();
});

it('when the seed fails, the preview is not left preparing', async () => {
  appReseed.mockRejectedValue(new Error('falló "seed"'));

  await expect(reloadBaseData(7, pr)).rejects.toThrow('falló "seed"');

  expect(markPrepared).toHaveBeenCalledWith(7);
});
