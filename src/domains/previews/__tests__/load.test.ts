import { describe, expect, it, vi } from 'vitest';
import { DataLoad, shortError, type PieceRan } from '../preview/load.js';

const eight = { what: '8 pedidos', where: 'Pedidos', path: '/pedidos', times: 8, sql: 'INSERT :n;' };
const ok = async (): Promise<PieceRan> => ({ ok: true });

describe('DataLoad (#1586)', () => {
  it('says each change of a row, with its screen', async () => {
    // Arrange
    const load = new DataLoad();
    const states: string[] = [];
    load.onChange(() => states.push(load.rows.map((r) => r.state).join()));
    const id = load.add({ what: 'Un pedido vencido' });

    // Act
    await load.run(id, { what: 'Un pedido vencido', where: 'Pedidos', path: '/pedidos', sql: 'INSERT 1;' }, ok);

    // Assert
    expect([...new Set(states)]).toEqual(['waiting', 'loading', 'done']);
    expect(load.rows).toEqual([{ id, what: 'Un pedido vencido', state: 'done', where: { label: 'Pedidos', path: '/pedidos' } }]);
    expect(load.firstAt).not.toBeNull();
  });

  it('counts the ones that go by many, and stops at the one that fails', async () => {
    // Arrange
    const load = new DataLoad();
    const one = vi.fn(async (n?: number): Promise<PieceRan> => (n === 4 ? { ok: false, error: 'repetido' } : { ok: true }));

    // Act
    const ran = await load.run(load.add(eight), eight, one);

    // Assert
    expect(one.mock.calls.map(([n]) => n)).toEqual([1, 2, 3, 4]);
    expect(ran).toEqual({ piece: eight, error: 'repetido', done: 3 });
    expect(load.rows[0]).toMatchObject({ done: 3, total: 8 });
  });

  it('goes on after the ones that are in', async () => {
    // Arrange
    const load = new DataLoad();
    const one = vi.fn(async (_n?: number) => ok());

    // Act
    await load.run(load.add(eight), { ...eight, from: 6 }, one);

    // Assert
    expect(one.mock.calls.map(([n]) => n)).toEqual([7, 8]);
    expect(load.rows[0]).toMatchObject({ state: 'done', done: 8 });
  });

  it('keeps what is in when it is cut, and says what was left', async () => {
    // Arrange
    const load = new DataLoad();
    const id = load.add(eight);
    load.add({ what: 'Un cliente nuevo' });
    const one = async (n?: number) => {
      if (n === 3) load.stop('move');

      return ok();
    };

    // Act
    const ran = await load.run(id, eight, one);
    load.end();

    // Assert
    expect(ran).toEqual({ piece: { ...eight, what: '8 pedidos: 3 de 8', times: 3 } });
    expect(load.rows.map(({ what, state }) => ({ what, state }))).toEqual([{ what: '8 pedidos: 3 de 8', state: 'done' }]);
    expect(load.left).toEqual(['Un cliente nuevo']);
    expect(load.signal.aborted).toBe(true);
  });
});

describe('shortError', () => {
  it('is what the database says, not what the statements before it printed', () => {
    // Arrange
    const output = 'SET\nINSERT 0 1\npsql:<stdin>:4: ERROR:  no existe la columna «vence»\nLINE 1: …';

    // Act
    const why = shortError(output);

    // Assert
    expect(why).toBe('no existe la columna «vence»');
  });

  it('is the first line when it is no error of the database', () => {
    expect(shortError('no cambió ninguna fila\ny algo más')).toBe('no cambió ninguna fila');
  });
});
