import { describe, expect, it, vi } from 'vitest';
import type { PortalUser, Team } from '../types.js';

// Invented people: carla administers, ana is of the team, beto left it, dana
// only asks, and eva is of the team with no account of ronin.
const accounts = [
  { email: 'carla@example.com', login: 'carla' },
  { email: 'ana@example.com', login: 'ana' },
  { email: 'beto@example.com', login: 'beto' },
  { email: 'dana@example.com' },
  { email: 'fede@example.com', login: 'fede', disabled: true },
] as PortalUser[];
const team: Team = {
  people: {
    carla: { role: 'admin' },
    ana: { workspaces: { contoso: { role: 'ninguno' } } },
    eva: { email: 'Eva@Example.com' },
    fede: {},
  },
  workspaceDefaults: {},
};
const normalizeEmail = (email: string) => email.trim().toLowerCase();
vi.mock('../accounts.js', () => ({ normalizeEmail, findUserByEmail: async (email: string) => accounts.find((a) => a.email === email) }));
vi.mock('../team-store.js', () => ({ readTeam: async () => team, withMember: vi.fn() }));
vi.mock('../workspace-scope.js', () => ({
  repoWorkspaces: async () =>
    new Map([
      ['northwind/shoppingcart', 'northwind'],
      ['contoso/contoso', 'contoso'],
    ]),
}));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'contoso/contoso' }] }));

const { seesByEmail } = await import('../by-email.js');

describe('whether an email sees a repo', () => {
  it.each([
    ['ana@example.com', 'northwind/shoppingcart', { ok: true, login: 'ana' }],
    ['ANA@example.com', 'northwind/shoppingcart', { ok: true, login: 'ana' }],
    ['ana@example.com', 'contoso/contoso', { ok: false, why: 'no ve ese repositorio' }],
    ['carla@example.com', 'contoso/contoso', { ok: true, login: 'carla' }],
    ['carla@example.com', 'otra/cosa', { ok: false, why: 'no ve ese repositorio' }],
    ['eva@example.com', 'contoso/contoso', { ok: true, login: 'eva' }],
    ['beto@example.com', 'northwind/shoppingcart', { ok: false, why: 'no está en el equipo' }],
    ['dana@example.com', 'northwind/shoppingcart', { ok: false, why: 'su cuenta solo hace pedidos' }],
    ['fede@example.com', 'northwind/shoppingcart', { ok: false, why: 'su cuenta está desactivada' }],
    ['nadie@example.com', 'northwind/shoppingcart', { ok: false, why: 'ningún usuario tiene ese correo' }],
  ])('%s in %s', async (email, repo, expected) => {
    expect(await seesByEmail(email, repo)).toEqual(expected);
  });
});
