import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// GitHub written by its API's paths from the chat (#1652), as who asked. Invented data.

const h = vi.hoisted(() => ({
  acciones: true,
  repos: ['northwind/shoppingcart'],
  identity: vi.fn(async (..._: unknown[]) => ({ id: '501', login: 'ana-dev' })),
  code: {} as { writeRaw?: ReturnType<typeof vi.fn> },
  reread: vi.fn(),
}));

vi.mock('@domains/access/team.js', () => ({ can: () => h.acciones }));
vi.mock('@domains/access/visible.js', () => ({ visibleRepos: async () => h.repos.map((productRepo) => ({ productRepo })) }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => ({ code: h.code, project: { repo: 'x' } }), personIdentity: h.identity }));
vi.mock('@apps/api/dashboard/items/github-moved.js', () => ({ rereadGithub: h.reread }));
vi.mock('@apps/api/dashboard/items/freshness.js', () => ({ expireItem: vi.fn() }));
vi.mock('../actions/check.js', () => ({ NO_PERMISSION: 'sin permiso' }));
vi.mock('../actions/reads.js', () => ({ REPO_NOT_SEEN: 'no lo ve' }));
vi.mock('../actions/dashboard-api.js', () => ({ writeApi: vi.fn() }));

const { runFreeWrite } = await import('../actions/writes.js');

const person = { access: {}, session: { login: 'persona' } } as unknown as Person;
const asked = (input: object) => runFreeWrite({ action: 'github-write', askedBy: 'persona', input } as unknown as ChatAction, person);
const LABEL = { method: 'POST', path: '/repos/northwind/shoppingcart/issues/27/labels', body: { labels: ['bug'] } };

describe('a write of GitHub from the chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.acciones = true;
    h.code = { writeRaw: vi.fn(async () => ({ number: 3, title: 'Enero', creator: { login: 'ana-dev' } })) };
  });

  it("goes with the person's account, and its page is read again", async () => {
    const done = await asked(LABEL);

    expect(done).toEqual({ result: { number: 3, title: 'Enero' } });
    expect(h.identity).toHaveBeenCalledWith('persona', expect.anything());
    expect(h.code.writeRaw).toHaveBeenCalledExactlyOnceWith(
      { repo: 'x' },
      { method: 'POST', path: '/issues/27/labels', body: { labels: ['bug'] } },
      { id: '501', login: 'ana-dev' },
    );
    expect(h.reread).toHaveBeenCalledWith('northwind/shoppingcart', [27]);
  });

  it('is refused where the person sees or may do nothing, and off its list', async () => {
    const elsewhere = await asked({ ...LABEL, path: '/repos/contoso/contoso/issues/27/labels' });
    h.acciones = false;
    const denied = await asked(LABEL);
    h.acciones = true;
    const merge = await asked({ method: 'PUT', path: '/repos/northwind/shoppingcart/pulls/27/merge' });

    expect([elsewhere, denied]).toEqual([{ why: 'no lo ve' }, { why: 'sin permiso' }]);
    expect(merge).toMatchObject({ why: expect.stringContaining('pr.merge') });
    expect(h.code.writeRaw).not.toHaveBeenCalled();
  });

  it('says what GitHub answered, and that another host has none', async () => {
    h.code.writeRaw!.mockRejectedValueOnce(new IntegrationError('invalid', 'la etiqueta no vale'));
    const invalid = await asked(LABEL);
    h.code = {};
    const other = await asked(LABEL);

    expect(invalid).toEqual({ why: 'la etiqueta no vale' });
    expect(other).toMatchObject({ why: expect.stringContaining('no está en GitHub') });
  });
});
