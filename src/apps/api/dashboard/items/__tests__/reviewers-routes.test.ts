import { beforeEach, describe, expect, it, vi } from 'vitest';

// Whom the review of a pull request can be asked of.
const choices = vi.hoisted(() => vi.fn());
const members = vi.hoisted(() => vi.fn());
const repo = vi.hoisted(() => ({ entry: {} as object }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../service.js', () => ({
  filesContext: async (_: unknown, id: string) =>
    id.endsWith('#27') ? { entry: { productRepo: 'northwind/shoppingcart', ...repo.entry }, prNumber: 27, files: { author: 'Ana', files: [] } } : null,
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({
    code: { reviewerChoices: choices, teamMembers: members },
    project: { repo: 'northwind/shoppingcart' },
    change: (n: number) => ({ id: `#${n}` }),
  }),
}));

const { IntegrationError } = await import('@platform/integrations/contract/errors.js');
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
  repo.entry = {};
  members.mockReset().mockResolvedValue(['ana', 'luis', 'eva', 'marta'].map((login) => ({ id: login, login })));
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

  it('says who is in the team of the repository, but for the author and the ones left out, only without a search', async () => {
    repo.entry = { reviewers: { team: 'pagos', max: 3, exclude: ['Marta'] } };

    const [all, searched] = await Promise.all([get(27), get(27, '?q=a')]);

    expect(await all.json()).toMatchObject({ team: ['luis', 'eva'] });
    expect(await searched.json()).not.toHaveProperty('team');
    expect(members).toHaveBeenCalledExactlyOnceWith({ repo: 'northwind/shoppingcart' }, 'pagos');
  });

  it('goes on without a team that cannot be read', async () => {
    repo.entry = { reviewers: { team: 'pagos', max: 3, exclude: [] } };
    members.mockRejectedValue(new IntegrationError('forbidden', 'GitHub: 403'));

    const res = await get(27);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ knows: ['luis'], people: ['luis', 'carla'], teams: ['pagos'] });
  });

  it('asks nothing for who cannot act, nor without a pull request', async () => {
    const [reader, none] = await Promise.all([get(27, '', READER), get(4)]);

    expect([reader.status, none.status]).toEqual([403, 404]);
    expect(choices).not.toHaveBeenCalled();
  });
});
