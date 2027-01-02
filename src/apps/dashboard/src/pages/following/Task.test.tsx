// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskPageView } from '@apps/dashboard/src/lib/tasks.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { Task } from './Task.js';

// A scheduled task (#961): written, and then its page. Invented data.

const SNAP = { me: 'ana-dev', repos: [], items: [], access: { admin: true, repos: [] }, workspaces: { current: 'tienda', list: [] } } as never;
const ID = '5b0c8a0e-2f0f-4e7e-9a53-0d9a4b1f0a11';
const TASK: TaskPageView = {
  id: ID,
  title: 'Errores nuevos',
  ask: 'Revisa los errores nuevos.',
  days: [1, 2, 3, 4, 5],
  at: '08:00',
  repo: null,
  proposes: true,
  tell: 'found',
  mail: false,
  enabled: true,
  next: '2026-12-17',
  last: null,
  runs: [{ id: 'r1', status: 'found', summary: 'Un error nuevo en el pago', at: '2026-12-16T14:00:00Z', took: 90_000 }],
  conversation: 'c1',
};
const sent: Array<{ method: string; path: string; body: unknown }> = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      const list = path === '/api/brief/tasks' && method === 'GET';

      return new Response(JSON.stringify(list ? { tasks: [], repos: ['northwind/shoppingcart'], mailTo: 'persona@gmail.com' } : TASK), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('a scheduled task', () => {
  it('is written from an example, and made when it has all it needs', async () => {
    // Arrange
    showPage(<Task id="nueva" />, { snap: SNAP });
    const create = (await screen.findByRole('button', { name: 'Crear la tarea' })) as HTMLButtonElement;
    const empty = create.disabled;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Trabajo sin movimiento' }));
    fireEvent.click(screen.getByRole('button', { name: 'mié' }));
    fireEvent.change(screen.getByLabelText('Dónde'), { target: { value: 'northwind/shoppingcart' } });
    fireEvent.click(screen.getByRole('button', { name: 'Siempre' }));
    fireEvent.click(create);

    // Assert
    expect(empty).toBe(true);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/api/brief/tasks',
      body: { title: 'Trabajo sin movimiento', days: [1, 3], at: '09:00', repo: 'northwind/shoppingcart', proposes: false, tell: 'always', mail: false },
    });
  });

  it('shows its runs, and runs now or pauses', async () => {
    // Arrange
    showPage(<Task id={ID} />, { snap: SNAP });
    await screen.findByText('Un error nuevo en el pago');

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar ahora' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Ejecutar ahora' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Acciones/ }));
    fireEvent.click(await screen.findByText('Pausar'));

    // Assert
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toMatchObject([
      { method: 'POST', path: `/api/brief/tasks/${ID}/run` },
      { method: 'PATCH', path: `/api/brief/tasks/${ID}`, body: { enabled: false } },
    ]);
    expect(screen.getByText(/Próxima: jueves, 17 de diciembre, 08:00/)).toBeTruthy();
  });
});
