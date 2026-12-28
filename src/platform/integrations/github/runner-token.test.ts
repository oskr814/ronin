import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ read: null as string | null }));
vi.mock('./read-token.js', () => ({ mintReadToken: async () => at.read }));

const { NoRunnerTokenError, runnerGitToken } = await import('./runner-token.js');

beforeEach(() => {
  at.read = null;
});

describe('what git brings the code with on another machine', () => {
  it('is the read token with an App', async () => {
    at.read = 'gh-app-lee';

    expect(await runnerGitToken('northwind/shoppingcart')).toBe('gh-app-lee');
  });

  it('is nothing without one, never the token ronin writes with', async () => {
    await expect(runnerGitToken('northwind/shoppingcart')).rejects.toBeInstanceOf(NoRunnerTokenError);
  });
});
