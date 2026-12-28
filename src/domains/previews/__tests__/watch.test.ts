import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const crashedServices = vi.fn();
const startService = vi.fn(async () => {});
const appRerun = vi.fn(async (..._: unknown[]) => {});
vi.mock('@domains/runtime/app.js', () => ({ crashedServices, startService, appRerun }));
const patchPreview = vi.fn();
const readPreviewOf = vi.fn();
vi.mock('../preview/state.js', () => ({ patchPreview, readPreviewOf, previewManifestPath: async () => '/s/manifest.json' }));
const busy = vi.fn(async () => false);
const acquire = vi.fn(async () => true);
const release = vi.fn(async () => {});
vi.mock('../preview/dirs.js', () => ({ previewWorkerBusy: busy, acquirePreviewLock: acquire, releasePreviewLock: release }));
vi.mock('../preview/check.js', () => ({ crashLine: (c: { service: string }) => `${c.service} se cayó.` }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ fs: { readFile: async () => '{}' } }) }));
const web = { name: 'web', start: 'pnpm dev' };
const app = { steps: [{ compose: 'up' }, { run: 'pnpm migrate' }, web] };
vi.mock('@domains/runtime/manifest.js', () => ({ APP_MANIFEST_FILE: 'ronin.app.json', parseAppManifest: () => ({ apps: { web: app } }) }));
vi.mock('@domains/runtime/preview-vars.js', () => ({ readPreviewVars: async () => ({ vars: { CLAVE: 'x' }, version: '1' }) }));

const { lookAfterData, lookAtServices, restartServices, watchServices } = await import('../preview/watch.js');

const api = { service: 'api', exitCode: 1, oom: true };
const now = new Date('2026-12-22T10:00:00Z');
const at = now.toISOString();

beforeEach(() => vi.clearAllMocks());

describe('watchServices', () => {
  it('starts again a service that went down', async () => {
    crashedServices.mockResolvedValue([api]);

    await watchServices({ prNumber: 7, dir: '/w', appName: 'web' }, now);

    expect(startService).toHaveBeenCalledWith('/w', 'api');
    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...api, at, again: false }] }, []);
  });

  it('leaves it down the second time, and says so once', async () => {
    crashedServices.mockResolvedValue([api]);

    await watchServices({ prNumber: 7, dir: '/w', appName: 'web', crashed: [{ ...api, at, again: false }] }, now);
    await watchServices({ prNumber: 7, dir: '/w', appName: 'web', crashed: [{ ...api, at, again: true }] }, now);

    expect(startService).not.toHaveBeenCalled();
    expect(patchPreview).toHaveBeenCalledTimes(1);
    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...api, at, again: true }] }, []);
  });

  it('forgets one it had left down once it is up again', async () => {
    const web = { service: 'web', exitCode: 1, oom: false, at, again: false };
    crashedServices.mockResolvedValue([]);

    await watchServices({ prNumber: 7, dir: '/w', appName: 'web', crashed: [{ ...api, at, again: true }] }, now);
    await watchServices({ prNumber: 7, dir: '/w', appName: 'web', crashed: [{ ...api, at, again: true }, web] }, now);

    expect(patchPreview.mock.calls).toEqual([
      [7, {}, ['crashed']],
      [7, { crashed: [web] }, []],
    ]);
  });

  it('changes nothing while all are up', async () => {
    crashedServices.mockResolvedValue([]);

    await watchServices({ prNumber: 7, dir: '/w', appName: 'web' }, now);

    expect(patchPreview).not.toHaveBeenCalled();
  });

  it('runs again only the step of a process that went down, with its variables (#1564)', async () => {
    const down = { service: 'web', exitCode: null, oom: false, process: true };
    crashedServices.mockResolvedValue([down]);

    await watchServices({ prNumber: 7, dir: '/w', appName: 'web' }, now);

    expect(appRerun).toHaveBeenCalledWith('/w', app, [web], { CLAVE: 'x' });
    expect(startService).not.toHaveBeenCalled();
    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...down, at, again: false }] }, []);
  });
});

const up = { prNumber: 7, status: 'up', dir: '/w', appName: 'web' };

describe('lookAtServices', () => {
  it('leaves alone a preview its worker has, and one with all up, without its lock', async () => {
    busy.mockResolvedValueOnce(true);
    crashedServices.mockResolvedValue([]);

    await lookAtServices(up as never);
    await lookAtServices(up as never);

    expect(crashedServices).toHaveBeenCalledTimes(1);
    expect(acquire).not.toHaveBeenCalled();
  });

  it('starts again what went down holding the lock, and lets go of it', async () => {
    crashedServices.mockResolvedValue([api]);
    readPreviewOf.mockResolvedValue(up);

    await lookAtServices(up as never);

    expect(startService).toHaveBeenCalledWith('/w', 'api');
    expect(release).toHaveBeenCalledWith(7);
  });
});

describe('lookAfterData', () => {
  it('starts again what went down while the data was made, and never fails it', async () => {
    readPreviewOf.mockResolvedValue(up);
    crashedServices.mockResolvedValueOnce([api]).mockRejectedValueOnce(new Error('docker no responde'));

    await lookAfterData(7);
    await lookAfterData(7);

    expect(startService).toHaveBeenCalledTimes(1);
  });
});

describe('restartServices', () => {
  it('starts what is down, and forgets it once it stays up', async () => {
    readPreviewOf.mockResolvedValue({ ...up, crashed: [{ ...api, at, again: true }] });
    crashedServices.mockResolvedValueOnce([api]).mockResolvedValueOnce([]);

    const started = await restartServices(7, 0);

    expect(started).toEqual(['api']);
    expect(patchPreview).toHaveBeenCalledWith(7, {}, ['crashed']);
  });

  it('fails, and says it is still down, when it goes down again', async () => {
    readPreviewOf.mockResolvedValue(up);
    crashedServices.mockResolvedValue([api]);

    await expect(restartServices(7, 0)).rejects.toThrow('api se cayó.');

    expect(patchPreview).toHaveBeenCalledWith(7, { crashed: [{ ...api, at: expect.any(String), again: true }] }, []);
  });

  it('does nothing when the preview is not up', async () => {
    readPreviewOf.mockResolvedValue({ ...up, status: 'paused' });

    expect(await restartServices(7, 0)).toBeNull();
    expect(crashedServices).not.toHaveBeenCalled();
  });
});
