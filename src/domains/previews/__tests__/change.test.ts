import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { openFakeChange } from './fake-code.js';

// What a preview reads and writes of its pull request, through the repo's
// code integration (#970).
const REPO = 'contoso/contoso';
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'contoso/contoso' }) }));

let code: FakeCode;
vi.mock('@platform/integrations/registry/code-of.js', async () => {
  const { fakeRepoCode } = await import('./fake-code.js');

  return { codeOf: async (repo: string) => fakeRepoCode(code, repo) };
});

const { commentOnPreviewChange, openChangeHeads, readPreviewChange, readPreviewChangeWaiting } = await import('../preview/change.js');

const comments = (pr: number) => code.world.comments(code.changeRef({ repo: REPO }, pr)).map((c) => c.body);

beforeEach(() => {
  code = new FakeCode();
});

describe('readPreviewChange', () => {
  it('reads the change with its head, its branches and whether it comes from a fork', async () => {
    // Arrange
    const sha = await openFakeChange(code, REPO, 818, 'catalogos');
    code.world.setFromFork(code.changeRef({ repo: REPO }, 818));

    // Act
    const pr = await readPreviewChange(818);

    // Assert
    expect(pr).toMatchObject({ state: 'open', headSha: sha, branch: 'catalogos', base: 'main', fromFork: true, title: 'Cambio 818' });
  });
});

describe('readPreviewChangeWaiting', () => {
  const limited = (ms: number) => new IntegrationError('rate_limited', 'límite', { resetAt: new Date(Date.now() + ms) });

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits for the limit to be over, says so once and reads it', async () => {
    // Arrange
    const sha = await openFakeChange(code, REPO, 818);
    vi.spyOn(code, 'getChange').mockRejectedValueOnce(limited(60_000)).mockRejectedValueOnce(limited(180_000));
    const waiting = vi.fn(async () => {});

    // Act
    const reading = readPreviewChangeWaiting(818, waiting);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    // Assert
    expect((await reading).headSha).toBe(sha);
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it('fails at once when the limit lasts longer than the wait, or it is something else', async () => {
    // Arrange
    const waiting = vi.fn(async () => {});
    const get = vi.spyOn(code, 'getChange');

    // Act and assert
    get.mockRejectedValueOnce(limited(50 * 60_000));
    await expect(readPreviewChangeWaiting(818, waiting)).rejects.toMatchObject({ code: 'rate_limited' });
    get.mockRejectedValueOnce(new IntegrationError('not_found', 'no está'));
    await expect(readPreviewChangeWaiting(818, waiting)).rejects.toMatchObject({ code: 'not_found' });
    expect(waiting).not.toHaveBeenCalled();
  });
});

describe('openChangeHeads', () => {
  it('gives the head of each open one asked for, and leaves out the closed ones', async () => {
    // Arrange
    const first = await openFakeChange(code, REPO, 818);
    await openFakeChange(code, REPO, 819);
    await openFakeChange(code, REPO, 820);
    code.world.closeByHand(code.changeRef({ repo: REPO }, 819));

    // Act
    const heads = await openChangeHeads([818, 819, 821]);

    // Assert
    expect([...heads]).toEqual([[818, first]]);
  });
});

describe('commentOnPreviewChange', () => {
  it('comments with the connection, without a signature when its account is only ronin', async () => {
    // Arrange
    await openFakeChange(code, REPO, 818);

    // Act
    await commentOnPreviewChange(818, 'La preview se pausó.');
    await commentOnPreviewChange(818, 'La preview se pausó.');

    // Assert
    expect(comments(818)).toEqual(['La preview se pausó.', 'La preview se pausó.']);
  });

  it('says nothing of itself with an account that is also the dev (#1394)', async () => {
    // Arrange
    code = new FakeCode({ actor: { profile: 'personal', identity: { id: '7', login: 'ana-dev' } } });
    await openFakeChange(code, REPO, 818);

    // Act
    await commentOnPreviewChange(818, 'La preview se pausó.');

    // Assert
    expect(comments(818)).toEqual(['La preview se pausó.']);
  });
});
