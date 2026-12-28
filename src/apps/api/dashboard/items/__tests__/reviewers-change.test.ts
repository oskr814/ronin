import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Discussion } from '../types.js';

// Choosing who reviews a pull request (#1146), as the person.
const h = vi.hoisted(() => ({ code: {} as Record<string, unknown>, done: [] as string[] }));
const PERSON = vi.hoisted(() => ({ id: 'u-ana', login: 'ana-dev' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({ code: h.code, change: (n: number) => ({ id: `#${n}` }) }),
  personIdentity: async () => PERSON,
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { runDecision } = await import('../decision.js');
const { reviewersChange, withReviewers } = await import('../reviewers.js');

const PR = { number: 7, author: 'ana-dev', state: 'OPEN', isDraft: false, headRefName: 'feat/cupones', comments: [], url: 'u7' } as unknown as Discussion;
const FILES = { fetchedAt: '', author: 'ana-dev', headSha: 'b', baseSha: 'c', files: [], threads: [] };
const change = (body: object, pr: Partial<Discussion> = {}) =>
  runDecision(
    { productRepo: 'acme/product', productRepoPath: '/tmp/x' },
    { prNumber: 7, files: FILES, pr: { ...PR, ...pr } },
    { login: 'ana-dev', token: 'gho_user' },
    { decision: 'reviewers', ...body },
    'ronin-agent',
  );

beforeEach(() => {
  h.done = [];
  h.code = {
    requestReview: async (_ref: unknown, names: string[], as: { login: string }, teams: string[]) =>
      void h.done.push(`${as.login} pide ${[...names, ...teams.map((t) => `equipo ${t}`)].join()}`),
    unrequestReview: async (_ref: unknown, names: string[], as: { login: string }) => void h.done.push(`${as.login} quita ${names.join()}`),
  };
});

describe('changing the reviewers', () => {
  it('asks the new ones first, and then stops waiting for the others', async () => {
    await change({ ask: ['carla', 'team:pagos'], drop: ['luis'] });

    expect(h.done).toEqual(['ana-dev pide carla,equipo pagos', 'ana-dev quita luis']);
  });

  it('takes nobody off when the new one cannot be asked', async () => {
    h.code.requestReview = async () => Promise.reject(new Error('no tiene acceso'));

    await expect(change({ ask: ['carla'], drop: ['luis'] })).rejects.toThrow('no tiene acceso');

    expect(h.done).toEqual([]);
  });

  it('refuses a draft, nobody, and what is not a name', async () => {
    await expect(change({ ask: ['carla'] }, { isDraft: true })).rejects.toThrow('no son borrador');
    await expect(change({})).rejects.toThrow('falta a quién pedirle la review');

    const read = [{ ask: ['../x'] }, { ask: 'carla' }, { ask: Array(16).fill('a') }, { drop: ['luis'] }].map((b) => reviewersChange(b));
    expect(read).toEqual([null, null, null, { ask: [], drop: ['luis'] }]);
  });

  it('shows it at once, leaving the teams and who already reviewed', () => {
    const reviewers: Discussion['reviewers'] = [
      { name: 'luis', state: 'waiting' },
      { name: 'luis', state: 'waiting', team: true },
      { name: 'eva', state: 'approved' },
    ];

    const { reviewers: shown } = withReviewers({ ...PR, reviewers }, { ask: ['carla', 'team:pagos'], drop: ['Luis', 'eva'] });

    expect(shown?.map((r) => `${r.team ? 'equipo ' : ''}${r.name} ${r.state}`)).toEqual([
      'equipo luis waiting',
      'equipo pagos waiting',
      'carla waiting',
      'eva approved',
    ]);
  });
});
