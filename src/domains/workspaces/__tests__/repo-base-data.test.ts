import { beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';

const askBaseData = vi.fn(async (_repo: string, _by: string) => {});
vi.mock('@domains/runtime/base-data.js', () => ({ askBaseData, baseDataView: async () => null }));

const { prepareAfterSave, prepareRepoBase, repoBaseData } = await import('../repo-base-data.js');

const REPO = 'northwind/shoppingcart';
const entries = [{ productRepo: REPO, productRepoPath: '/repos/shoppingcart' }] as RepoEntry[];
const manifest = (data: boolean) =>
  JSON.stringify({ compose: {}, commands: [{ run: 'npm run seed', ...(data ? { data } : {}) }], apps: [{ run: 'npm start', url: 'http://localhost:3000' }] });

beforeEach(() => {
  askBaseData.mockReset();
  Object.assign(config, { previewsEnabled: true });
});

describe('the base of a repo', () => {
  it('is prepared when its manifest is saved, if a command loads data', async () => {
    await prepareAfterSave('ana', REPO, manifest(true));
    await prepareAfterSave('ana', REPO, manifest(false));
    await prepareAfterSave('ana', REPO, null);

    expect(askBaseData.mock.calls).toEqual([[REPO, 'ana']]);
  });

  it('never undoes the save when it can not be asked for', async () => {
    askBaseData.mockRejectedValueOnce(new Error('sin base'));

    await expect(prepareAfterSave('ana', REPO, manifest(true))).resolves.toBeUndefined();
  });

  it('is not prepared with the previews off, and says so', async () => {
    Object.assign(config, { previewsEnabled: false });

    await prepareAfterSave('ana', REPO, manifest(true));
    const asked = prepareRepoBase('ana', REPO, entries);

    await expect(asked).rejects.toThrow('Las previews están apagadas');
    expect(await repoBaseData(REPO, entries)).toEqual({ previews: false, base: null });
    expect(askBaseData).not.toHaveBeenCalled();
  });

  it('is only for a repo of the installation', async () => {
    await expect(prepareRepoBase('ana', 'northwind/otro', entries)).rejects.toThrow('no está en ronin');
  });
});
