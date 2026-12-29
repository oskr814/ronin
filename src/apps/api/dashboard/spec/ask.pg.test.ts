import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';

// Asking for the spec of a tracker's issue ronin doesn't have yet, in the
// repository named (the workspace's chat says which). Invented repositories.

const SHOP = 'northwind/shoppingcart';
const API = 'northwind/payments';
const HIDDEN = 'northwind/payroll';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@domains/access/visible.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/visible.js')>()),
  visibleRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'northwind/payments' }],
}));
vi.mock('@domains/spec/lifecycle.js', () => ({ start: vi.fn() }));
vi.mock('@domains/spec/milestones.js', () => ({ announce: vi.fn(async () => undefined) }));
vi.mock('./offered.js', () => ({ specOffered: async () => null }));
const model = vi.hoisted(() => ({ adoptTrackerWork: vi.fn(async () => ({ id: null })), adoptRepoIssue: vi.fn(async () => false) }));
vi.mock('@domains/model/tracker-work.js', () => model);
vi.mock('@apps/api/dashboard/items/tracker.js', () => ({ forgetOpen: vi.fn(), trackerIssue: async () => ({ title: 'Reembolsos' }) }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  issueOfItem: async (_access: Access, id: string) => ({
    entry: { productRepo: 'northwind/shoppingcart' },
    ref: {
      kind: 'work',
      id,
      key: id.split('/')[1],
      tracker: { connectionId: 'c', kind: 'work', id: 'id-1' },
      pending: { workspace: 'tienda', repos: ['northwind/shoppingcart', 'northwind/payments', 'northwind/payroll'] },
    },
    title: 'Reembolsos',
    workId: null,
  }),
}));

const { askSpec } = await import('./ask.js');

const who = (acciones: string[]) => ({
  login: 'ana-dev',
  access: {
    admin: false,
    repos: [SHOP, API].map((repo) => ({ repo, role: 'todo', perms: { notas: true, aprobar: true, acciones: acciones.includes(repo), desplegar: false } })),
  } as Access,
});

describe.skipIf(!TEST_DATABASE_URL)("asking for the spec of a tracker's issue in the repository named", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("starts it there and not in its page's, which is the one without a name", async () => {
    // Act
    const named = await askSpec(db!, who([SHOP, API]), { item: 'tienda/SAN-50', repo: API });
    const unnamed = await askSpec(db!, who([SHOP, API]), { item: 'tienda/SAN-51' });

    // Assert
    expect([named.repo, unnamed.repo]).toEqual([API, SHOP]);
    expect(model.adoptTrackerWork).toHaveBeenNthCalledWith(1, db, API, expect.anything(), 'ana-dev', { origin: 'spec' });
  });

  it.each([
    ['one that is not of the issue', 'contoso/contoso', 409],
    ['one the person does not see', HIDDEN, 409],
    ['one where they lack acciones', API, 403],
  ])('refuses %s, without taking the issue', async (_, repo, status) => {
    // Act
    const asked = askSpec(db!, who([SHOP]), { item: 'tienda/SAN-52', repo });

    // Assert
    await expect(asked).rejects.toMatchObject({ status });
    expect(model.adoptTrackerWork).not.toHaveBeenCalled();
  });
});
