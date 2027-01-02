// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BriefView, FollowingView } from '@apps/dashboard/src/lib/brief.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { Following } from './Following.js';

// Seguimiento (#961): the person's brief, what they asked of it and what's looked at. Invented data.

const SNAP = { me: 'ana-dev', repos: [], items: [], access: { admin: true, repos: [] }, workspaces: { current: 'tienda', list: [] } } as never;
const TASKS = {
  tasks: [
    {
      id: 't-1',
      title: 'Builds que fallan',
      days: [5],
      at: '16:00',
      enabled: false,
      last: { id: 'r1', status: 'none', summary: 'Los checks de la semana', at: '2026-12-28T18:00:00Z', took: null },
    },
  ],
  repos: [],
  mailTo: null,
};
let brief: Partial<BriefView>;
let following: FollowingView;
const sent: Array<{ method: string; path: string; body: unknown }> = [];

beforeEach(() => {
  sent.length = 0;
  brief = { can: true, enabled: true, at: '08:00', urgent: true, mail: false, open: [] };
  following = {
    rules: [{ id: 'r1', text: 'Sin dependencias', createdAt: '2026-12-28T18:00:00Z' }],
    sources: [
      { id: 'work', kind: 'work', name: 'Trabajo detenido', on: true },
      { id: 't1', kind: 'sentry', name: 'Sentry', slug: 'sentry', on: false },
    ],
    mailTo: 'persona@gmail.com',
    admin: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (method === 'DELETE') following = { ...following, rules: [] };

      return new Response(JSON.stringify(path === '/api/brief' ? brief : path === '/api/brief/tasks' ? TASKS : following), {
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

describe('Seguimiento', () => {
  it('lists the person’s tasks, each with when and what it left', async () => {
    // Act
    showPage(<Following />, { snap: SNAP });
    const row = await screen.findByRole('button', { name: /Builds que fallan/ });

    // Assert
    expect(row.textContent).toContain('Cada viernes, 16:00');
    expect(row.textContent).toContain('En pausa');
    expect(row.textContent).toContain('Los checks de la semana');
  });

  it('shows what the person asked for, and takes it back', async () => {
    // Arrange
    showPage(<Following />, { snap: SNAP });

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar: Sin dependencias' }));

    // Assert
    await screen.findByText('Nada todavía.');
    expect(sent).toMatchObject([{ method: 'DELETE', path: '/api/brief/rules/r1' }]);
  });

  it('switches the urgent notices, the email and a source', async () => {
    // Arrange
    showPage(<Following />, { snap: SNAP });

    // Act
    fireEvent.click(await screen.findByRole('switch', { name: 'Avisar lo urgente' }));
    fireEvent.click(screen.getByRole('switch', { name: 'También por correo' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Sentry' }));

    // Assert
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((s) => s.body)).toEqual([{ urgent: false }, { mail: true }, { source: 't1', on: true }]);
  });

  it('leaves the sources to an administrator, and hides what does not apply', async () => {
    // Arrange
    brief = { ...brief, enabled: false };
    following = { ...following, admin: false, mailTo: null };

    // Act
    showPage(<Following />, { snap: SNAP });

    // Assert
    expect(((await screen.findByRole('switch', { name: 'Sentry' })) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('switch', { name: 'Avisar lo urgente' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Conectar' })).toBeNull();
  });
});
