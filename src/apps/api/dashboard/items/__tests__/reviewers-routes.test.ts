import { beforeEach, describe, expect, it, vi } from 'vitest';

// Whom the review of a pull request can be asked of.
const choices = vi.hoisted(() => vi.fn());
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../service.js', () => ({
  filesContext: async (_: unknown, id: string) =>
    id.endsWith('#27') ? { entry: { productRepo: 'northwind/shoppingcart' }, prNumber: 27, files: { author: 'Ana', files: [] } } : null,
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({ code: { reviewerChoices: choices }, change: (n: number) => ({ id: `#${n}` }) }),
}));

const { reviewersRoutes } = await import('../routes/reviewers.js');

const ADMIN = { session: { login: 'persona', token: 't' }, access: { admin: true, repos: [] }, incoming: {} as never, outgoing: {} as never };
const READER = {
  ...ADMIN,
  access: {
    admin: false,
    repos: [{ repo: 'northwind/shoppingcart', role: 'lectura', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }],
  },
};
const get = (n: number, q = '', env: object = ADMIN) =>
  reviewersRoutes().request(`/${encodeURIComponent(`northwind/shoppingcart#${n}`)}/reviewers${q}`, { method: 'GET' }, env);

beforeEach(() => {
  choices
    .mockReset()
    .mockResolvedValue({ knows: [{ id: '2', login: 'luis' }], people: ['ana', 'luis', 'carla'].map((login) => ({ id: login, login })), teams: ['pagos'] });
});

describe('whom a review can be asked of', () => {
  it('says who knows the code and who matches, but for the author', async () => {
    const res = await get(27, '?q=%20a%20');

    expect(await res.json()).toEqual({ knows: ['luis'], people: ['luis', 'carla'], teams: ['pagos'] });
    expect(choices).toHaveBeenCalledWith({ id: '#27' }, 'a');
  });

  it('asks nothing for who cannot act, nor without a pull request', async () => {
    const [reader, none] = await Promise.all([get(27, '', READER), get(4)]);

    expect([reader.status, none.status]).toEqual([403, 404]);
    expect(choices).not.toHaveBeenCalled();
  });
});
