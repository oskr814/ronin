import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import type { Discussion } from '../types.js';

// Reminding whoever a pull request waits for, as the person, on the fake code integration.
const { fakeRepoCode, openPr } = await import('./fake-code.js');
const code = vi.hoisted(() => ({ repo: null as unknown as RepoCode }));
const PERSON = vi.hoisted(() => ({ id: 'u-ana', login: 'ana-dev' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo, personIdentity: async () => PERSON }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { runDecision } = await import('../decision.js');
const { justReminded, remindText } = await import('../remind.js');

const FILES = { fetchedAt: '', author: 'ana-dev', headSha: 'b'.repeat(40), baseSha: 'c'.repeat(40), files: [], threads: [] };
const PR: Discussion = {
  number: 7,
  title: 't',
  body: '',
  author: 'ana-dev',
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  comments: [],
  mergeable: 'MERGEABLE',
  headRefName: 'feat/cupones',
  reviewers: [
    { name: 'luis', state: 'waiting' },
    { name: 'carla', state: 'waiting' },
    { name: 'eva', state: 'approved' },
    { name: 'ana-dev', state: 'waiting' },
    { name: 'Plataforma', state: 'waiting', team: true },
  ],
};

let fake: ReturnType<typeof fakeRepoCode>['fake'];
let ref: ExternalRef;
const remind = (pr: Partial<Discussion> = {}) =>
  runDecision(
    { productRepo: 'acme/product', productRepoPath: '/tmp/x' },
    { prNumber: 7, files: FILES, pr: { ...PR, ...pr } },
    { login: 'ana-dev', token: 'gho_user' },
    { decision: 'remind' },
    'ronin-agent',
  );
const written = async () => (await fake.discussion(ref)).comments;
const reminded = (people: string[], hours: number): Discussion['comments'] => [
  { author: 'ana-dev', body: remindText(people), createdAt: new Date(Date.now() - hours * 3_600_000).toISOString(), url: '' },
];

beforeEach(async () => {
  ({ fake, code: code.repo } = fakeRepoCode('acme/product'));
  ref = await openPr(fake, 'acme/product', 7, 'feat/cupones');
});

describe('reminding a review', () => {
  it('names only the people it waits for, as the person', async () => {
    await remind();

    const [comment, ...more] = await written();
    expect(more).toEqual([]);
    expect(comment!.author).toMatchObject(PERSON);
    expect(comment!.body).toBe('@luis y @carla: sigue pendiente su review.\n\n<!-- ronin:remind -->');
  });

  it('writes nothing twice in a day, nor when it waits for nobody', async () => {
    await expect(remind({ comments: reminded(['luis', 'carla'], 3) })).rejects.toThrow('ya se envió un recordatorio en las últimas 24 horas');
    await expect(remind({ reviewers: [{ name: 'eva', state: 'approved' }] })).rejects.toThrow('ya no espera la review de nadie');
    await expect(remind({ isDraft: true })).rejects.toThrow();

    expect(await written()).toEqual([]);
  });

  it('reminds again the next day, or when someone else was asked since', () => {
    expect(justReminded({ comments: reminded(['luis'], 25) }, ['luis'])).toBe(false);
    expect(justReminded({ comments: reminded(['luis'], 1) }, ['luis', 'carla'])).toBe(false);
    expect(justReminded({ comments: reminded(['luis', 'carla'], 1) }, ['Luis'])).toBe(true);
  });
});
