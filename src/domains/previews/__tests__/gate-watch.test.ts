import { beforeEach, describe, expect, it, vi } from 'vitest';

const info = vi.fn();
const error = vi.fn();
vi.mock('@platform/logger.js', () => ({ log: { error: (...a: unknown[]) => error(...a), info: (...a: unknown[]) => info(...a) } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));

const { createWatch } = await import('../gate/watch.js');
const { PreviewPorts } = await import('../gate/ports.js');

const cart = { repo: 'northwind/shoppingcart', pr: 7, local: 5173 };

beforeEach(() => {
  info.mockClear();
  error.mockClear();
});

describe('who opens a preview', () => {
  it('says once an hour who would be left out, and nothing of who sees the repo', async () => {
    // Arrange
    let now = 0;
    const see = vi.fn(async (email: string) =>
      email === 'ana@example.com' ? { ok: true as const, login: 'ana' } : { ok: false as const, why: 'no ve ese repositorio' },
    );
    const watch = createWatch(see, () => now);

    // Act
    await watch('ana@example.com', cart);
    for (now of [0, 1_000, 60_000]) await watch('beto@example.com', cart);
    const first = info.mock.calls.length;
    now = 61 * 60_000;
    await watch('beto@example.com', cart);

    // Assert
    expect(first).toBe(1);
    expect(info).toHaveBeenCalledTimes(2);
    expect(info.mock.calls[0]![0]).toContain('beto@example.com entró, y no tendría acceso: no ve ese repositorio');
    // The second one, a second later, wasn't even asked.
    expect(see).toHaveBeenCalledTimes(4);
  });

  it('tells apart a machine without an account, and never throws', async () => {
    const watch = createWatch(async () => {
      throw new Error('sin base');
    });

    await watch(null, cart);
    await watch('ana@example.com', cart);

    expect(info.mock.calls[0]![0]).toContain('un dispositivo sin cuenta');
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('the port of each preview', () => {
  it('is read at most once a second, and again for one it does not know', async () => {
    // Arrange
    let now = 0;
    let ports = new Map([[20001, cart]]);
    const read = vi.fn(async () => ports);
    const known = new PreviewPorts(read, () => now);

    // Act
    await Promise.all([known.behind(20001), known.behind(20001)]);
    now = 500;
    await known.behind(20001);
    const held = read.mock.calls.length;
    ports = new Map([
      [20001, { ...cart, local: 6000 }],
      [20002, cart],
    ]);
    const other = await known.behind(20002);

    // Assert
    expect(held).toBe(1);
    expect(other).toEqual(cart);
    expect((await known.behind(20001))?.local).toBe(6000);
  });

  it('keeps what it knew while the database is away, and forgets when told', async () => {
    let now = 0;
    const read = vi.fn(async () => new Map([[20001, cart]]));
    const known = new PreviewPorts(read, () => now);
    await known.behind(20001);
    known.forget();
    read.mockRejectedValue(new Error('sin base'));

    const kept = await known.behind(20001);

    expect(read).toHaveBeenCalledTimes(2);
    expect(kept).toEqual(cart);
    now = 5_000;
    await expect(known.behind(20009)).rejects.toThrow('sin base');
  });
});
