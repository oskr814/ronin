import { beforeEach, describe, expect, it, vi } from 'vitest';

// Whom the review of a pull request can be asked of.
const suggested = vi.hoisted(() => vi.fn());
const find = vi.hoisted(() => vi.fn());
const members = vi.hoisted(() => vi.fn());
const repo = vi.hoisted(() => ({ entry: {} as object }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../service.js', () => ({
  filesContext: async (_: unknown, id: string) =>
    id.endsWith('#27') ? { entry: { productRepo: 'northwind/shoppingcart', ...repo.entry }, prNumber: 27, files: { author: 'Ana', files: [] } } : null,
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({
    code: { suggestedReviewers: suggested, findReviewers: find },
    project: { repo: 'northwind/shoppingcart' },
    change: (n: number) => ({ id: `#${n}` }),
  }),
}));

// Kept in the base: reviewer-lists.pg.test.ts.
vi.mock('../reviewer-lists.js', () => ({
  membersOf: (_repo: string, _code: object, team: string) => members(team),
  peopleOf: async () => ['ana', 'luis', 'carla'],
  teamsOf: async () => [{ slug: 'pagos', name: 'Pagos y cobros' }],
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
  members.mockReset().mockResolvedValue(['ana', 'luis', 'eva', 'marta']);
  suggested.mockReset().mockResolvedValue([{ id: '2', login: 'luis' }]);
  find.mockReset().mockResolvedValue(['ana', 'marcos'].map((login) => ({ id: login, login })));
});

const limit = () => new IntegrationError('rate_limited', 'límite', { resetAt: new Date('2026-12-29T15:42:00Z') });

describe('whom a review can be asked of', () => {
  it('without a search, says who knows the code and who is kept, but for the author, asking only who knows it', async () => {
    const res = await get(27);

    expect(await res.json()).toEqual({ knows: ['luis'], people: ['luis', 'carla'], teams: ['pagos'] });
    expect(suggested).toHaveBeenCalledWith({ id: '#27' });
    expect(find).not.toHaveBeenCalled();
  });

  it('searches everybody by their name, and the teams kept', async () => {
    const [people, team] = await Promise.all([get(27, '?q=%20ma%20'), get(27, '?q=cobros')]);

    expect(await people.json()).toEqual({ knows: [], people: ['marcos'], teams: [] });
    expect(await team.json()).toMatchObject({ teams: ['pagos'] });
    expect(find).toHaveBeenCalledWith({ repo: 'northwind/shoppingcart' }, 'ma');
    expect(suggested).not.toHaveBeenCalled();
  });

  it('with a single letter, searches only who is kept', async () => {
    const res = await get(27, '?q=c');

    expect(await res.json()).toMatchObject({ people: ['carla'] });
    expect(find).not.toHaveBeenCalled();
  });

  it('with the limit of the integration hit, says what is kept and until when', async () => {
    repo.entry = { reviewers: { team: 'pagos', max: 3, exclude: [] } };
    suggested.mockRejectedValue(limit());
    find.mockRejectedValue(limit());

    const [first, searched] = await Promise.all([get(27), get(27, '?q=lu')]);

    expect(await first.json()).toMatchObject({ knows: [], team: ['luis', 'eva', 'marta'], limitedUntil: '2026-12-29T15:42:00.000Z' });
    expect(await searched.json()).toMatchObject({ people: ['luis'], limitedUntil: '2026-12-29T15:42:00.000Z' });
  });

  it('says who is in the team of the repository, but for the author and the ones left out, only without a search', async () => {
    repo.entry = { reviewers: { team: 'pagos', max: 3, exclude: ['Marta'] } };

    const [all, searched] = await Promise.all([get(27), get(27, '?q=an')]);

    expect(await all.json()).toMatchObject({ team: ['luis', 'eva'] });
    expect(await searched.json()).not.toHaveProperty('team');
    expect(members).toHaveBeenCalledExactlyOnceWith('pagos');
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
    expect(suggested).not.toHaveBeenCalled();
  });
});
