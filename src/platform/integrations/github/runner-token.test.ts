import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ read: null as string | null, config: { githubToken: 'gh-escribe' } }));
vi.mock('@platform/config/config.js', () => ({ config: at.config }));
vi.mock('./read-token.js', () => ({ mintReadToken: async () => at.read }));

const { runnerGitToken } = await import('./runner-token.js');

beforeEach(() => {
  at.read = null;
  at.config.githubToken = 'gh-escribe';
});

describe('what git brings the code with on another machine', () => {
  it('is the read token with an App', async () => {
    at.read = 'gh-app-lee';

    expect(await runnerGitToken('northwind/shoppingcart')).toBe('gh-app-lee');
  });

  it('is the personal token without one', async () => {
    expect(await runnerGitToken('northwind/shoppingcart')).toBe('gh-escribe');
  });

  it('fails without any', async () => {
    at.config.githubToken = '';

    await expect(runnerGitToken('northwind/shoppingcart')).rejects.toThrow('no hay una credencial');
  });
});
