// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageView, type ThreadParts } from './Thread.js';
import type { DataRow, Message } from './types.js';

// The data of a preview in its conversation (#1586). Invented data.

afterEach(cleanup);

const onRetryData = vi.fn();
const parts: ThreadParts = { when: () => 'ahora', text: (m) => (m.text ? <p>{m.text}</p> : null), note: () => null, onRetryData };
const load = (data: DataRow[], over: Partial<Message> = {}): Message => ({
  id: '7',
  author: 'ronin',
  fromAgent: true,
  at: '2026-12-01T10:00:00Z',
  text: '',
  status: 'working',
  data,
  ...over,
});

describe('the data of a preview in the thread', () => {
  it('says nothing was cut while its rows are on their way with no text', () => {
    // Act
    render(<MessageView m={load([{ id: 'a', what: 'Un pedido vencido', state: 'loading' }])} parts={parts} />);

    // Assert
    expect(screen.getByText('Un pedido vencido')).toBeTruthy();
    expect(screen.queryByText('La respuesta se cortó antes de terminar.')).toBeNull();
  });

  it('offers again only what can be loaded, with why it failed', () => {
    // Arrange
    const rows: DataRow[] = [
      { id: 'a', what: 'Un cupón', state: 'failed', why: 'no existe la columna' },
      { id: 'b', what: 'El correo', state: 'failed', why: 'llega de afuera', final: true },
    ];
    const message = load(rows, { status: 'done', text: 'No se pudo:' });
    render(<MessageView m={message} parts={parts} />);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));

    // Assert
    expect(onRetryData.mock.calls).toEqual([[message, 'a']]);
    expect(screen.getByText('llega de afuera')).toBeTruthy();
  });
});
