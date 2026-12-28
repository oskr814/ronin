// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn(async (_: unknown) => ({}));
vi.mock('@apps/dashboard/src/api.js', () => ({
  client: { api: { items: { ':id': { 'preview-restart': { $post: (given: unknown) => post(given) } } } } },
  ok: async (answer: unknown) => answer,
}));
const toast = vi.fn();
vi.mock('@apps/dashboard/src/shell/hooks.js', () => ({ useShell: () => ({ toast }) }));
vi.mock('@apps/dashboard/src/shell/state.js', () => ({ loadRuns: async () => {} }));

const { Restart } = await import('./Restart.js');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Restart', () => {
  it('asks for the services that are down to be started again', async () => {
    render(<Restart item="northwind/shoppingcart#7" count={1} last={undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar el servicio' }));

    await waitFor(() => expect(post).toHaveBeenCalledWith({ param: { id: 'northwind%2Fshoppingcart%237' } }));
  });

  it('waits while one is under way, and says why the last one failed', () => {
    const { rerender } = render(<Restart item="a/b#7" count={2} last={{ status: 'running' } as never} />);
    const going = screen.getByRole('button') as HTMLButtonElement;
    const waiting = [going.textContent, going.disabled];

    rerender(<Restart item="a/b#7" count={2} last={{ status: 'failed', error: 'No se pudo volver a arrancar.', messages: [] } as never} />);

    expect(waiting).toEqual(['Reiniciando…', true]);
    expect(screen.getByRole('alert').textContent).toBe('No se pudo volver a arrancar.');
    expect(screen.getByRole('button', { name: 'Reiniciar los servicios' })).toBeTruthy();
  });
});
