import { beforeEach, describe, expect, it, vi } from 'vitest';

// A command on a PR's preview, asked for in the chat: on that preview's
// stack, only while it's up and for who may act in the repository.

const REPO = 'northwind/shoppingcart';

const h = vi.hoisted(() => ({
  previews: new Map<number, { status: 'up' | 'paused'; dir: string }>(),
  acciones: true,
  asked: [] as unknown[][],
  exec: vi.fn(async (..._: unknown[]) => ({ exitCode: 0, output: 'UPDATE 1' })),
}));

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [] }));
vi.mock('@domains/access/team.js', () => ({
  teamAccess: async (session: { login: string }) => session.login,
  can: (...args: unknown[]) => {
    h.asked.push(args);

    return h.acciones;
  },
}));
vi.mock('@domains/runtime/app.js', () => ({ checkoutAgent: async (dir: string) => ({ uid: 2001, dir }) }));
vi.mock('@domains/runtime/services.js', () => ({
  appStack: (dir: string, owner: unknown) => ({ exec: (...args: unknown[]) => h.exec(dir, owner, ...args) }),
}));
vi.mock('../preview/state.js', () => ({ readPreviewOf: async (pr: number) => h.previews.get(pr) ?? null }));

const addToSaved = vi.fn(async (..._: unknown[]) => {});
vi.mock('../preview/saved.js', async (importOriginal) => ({ ...(await importOriginal<object>()), addToSaved: (...args: unknown[]) => addToSaved(...args) }));

const { execInPreview } = await import('../preview/exec.js');

const INPUT = { service: 'db', command: 'psql -v ON_ERROR_STOP=1', oneOff: false, stdin: 'select 1;' };

describe('a command on a preview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.acciones = true;
    h.asked = [];
    h.previews = new Map([
      [51, { status: 'up', dir: '/w/workshop-51' }],
      [52, { status: 'up', dir: '/w/workshop-52' }],
      [53, { status: 'paused', dir: '/w/workshop-53' }],
    ]);
  });

  it('runs on the stack of that PR’s preview, as the user of its checkout', async () => {
    // Act
    const done = await execInPreview(51, 'persona', INPUT);

    // Assert
    expect(done).toEqual({ exitCode: 0, output: 'UPDATE 1' });
    expect(h.exec.mock.calls).toEqual([['/w/workshop-51', { uid: 2001, dir: '/w/workshop-51' }, 'db', INPUT.command, false, 'select 1;']]);
    expect(h.asked).toEqual([['persona', REPO, 'acciones']]);
  });

  it('keeps the SQL that changed the data, not what only read or failed (#1586)', async () => {
    // Arrange
    const update = { ...INPUT, stdin: 'update pedidos set vence = now();' };
    h.exec.mockResolvedValueOnce({ exitCode: 3, output: 'ERROR' });

    // Act
    await execInPreview(51, 'persona', update);
    await execInPreview(51, 'persona', INPUT);
    await execInPreview(51, 'persona', update);

    // Assert
    expect(addToSaved).toHaveBeenCalledTimes(1);
    expect(addToSaved.mock.calls[0]![2]).toEqual([{ sql: update.stdin, via: { service: 'db', command: INPUT.command, oneOff: false } }]);
  });

  it('is refused with the preview paused, or without one', async () => {
    // Act
    const refused = await Promise.allSettled([execInPreview(53, 'persona', INPUT), execInPreview(54, 'persona', INPUT)]);

    // Assert
    for (const r of refused)
      expect(r).toMatchObject({ status: 'rejected', reason: { message: 'la preview no está arriba: primero se levanta con preview.up' } });
    expect(h.exec).not.toHaveBeenCalled();
  });

  it('is refused to who has no acciones in the repository', async () => {
    // Arrange
    h.acciones = false;

    // Act
    const run = execInPreview(51, 'persona', INPUT);

    // Assert
    await expect(run).rejects.toThrow('no tiene permiso de acciones');
    expect(h.exec).not.toHaveBeenCalled();
  });
});
