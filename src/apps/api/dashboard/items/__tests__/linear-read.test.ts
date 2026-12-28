import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

const tracker = { name: 'github' };
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({
  issuesOf: async () => {
    throw new IntegrationError('transient', 'sin red');
  },
  trackerOf: async () => tracker.name,
}));

const { repoLinear, resetLinearCache } = await import('../linear.js');

const entry = { productRepo: 'northwind/shoppingcart' } as RepoEntry;

describe("the tracker's plan of a repo whose tracker doesn't answer", () => {
  beforeEach(resetLinearCache);

  it("says nothing of a plan with GitHub's issues: they have none", async () => {
    tracker.name = 'github';

    expect(await repoLinear(entry, undefined)).toBeUndefined();
  });

  it("keeps the error with Linear's", async () => {
    tracker.name = 'linear';

    expect(await repoLinear(entry, undefined)).toMatchObject({ repo: 'northwind/shoppingcart', error: 'sin red' });
  });
});
