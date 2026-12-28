import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => vi.fn());
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({ connectionId: repo.split('/')[0], project: { repo }, code: { askedOf: asked } }),
}));

const { askedOf, forgetTeamAsks } = await import('../team-asks.js');

const REPOS = ['northwind/shoppingcart', 'northwind/notas', 'contoso/contoso'];
const settled = () => new Promise((done) => setTimeout(done));

beforeEach(() => {
  forgetTeamAsks();
  asked.mockReset().mockImplementation(async (projects: Array<{ repo: string }>) => [{ repo: projects[0]!.repo.toUpperCase(), number: 7 }]);
});

describe('what waits for someone through a team', () => {
  it('is read in the background, once per connection, and kept a minute', async () => {
    const first = askedOf('ana', REPOS);
    askedOf('ana', REPOS);
    await settled();
    const next = askedOf('ana', REPOS);

    expect([...first]).toEqual([]);
    expect([...next].sort()).toEqual(['contoso/contoso#7', 'northwind/shoppingcart#7']);
    expect(asked).toHaveBeenCalledTimes(2);

    askedOf('ana', REPOS, Date.now() + 61_000);
    await settled();
    expect(asked).toHaveBeenCalledTimes(4);
  });

  it('keeps what it knew when it cannot be read, and asks nothing without a team', async () => {
    askedOf('ana', REPOS);
    await settled();
    asked.mockRejectedValue(new Error('sin respuesta'));

    askedOf('ana', REPOS, Date.now() + 61_000);
    await settled();

    expect(askedOf('ana', REPOS).size).toBe(2);
    expect(askedOf('ana', []).size).toBe(0);
  });
});
