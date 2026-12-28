// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { OwnReview } from './model.js';
import { OwnCard } from './components/Reviews/OwnCard.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const REPO = 'northwind/shoppingcart';
const row = (number: number, title: string, days: number, over: Pick<OwnReview, 'state' | 'who'> & Partial<OwnReview>): OwnReview => ({
  id: `${REPO}#${number}`,
  repo: REPO,
  number,
  title,
  since: new Date(NOW - days * 86_400_000).toISOString(),
  ...over,
});
const OWN = [
  row(16, 'Validar totales', 3, { state: 'waiting', who: ['luis', 'eva'] }),
  row(10, 'Aplicar cupones', 0.2, { state: 'waiting', who: ['carla'] }),
  row(8, 'Convertir medidas', 1, { state: 'changes', who: ['luis'], moved: true }),
  row(7, 'Sumar el envío', 1, { state: 'changes', who: ['carla'], moved: false }),
  row(5, 'Corregir el README', 1, { state: 'approved', who: ['luis'] }),
];

let sent: string[];
let refuse: string | null;
beforeEach(() => {
  sent = [];
  refuse = null;
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = decodeURIComponent(new URL(String(input), 'http://x').pathname);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (init?.method !== 'POST') return json({});
      const { decision } = JSON.parse(String(init.body)) as { decision: string };
      sent.push(`${path.match(/#\d+/)?.[0]} ${decision}`);

      return refuse && path.includes(refuse) ? json({ error: 'ya se envió un recordatorio en las últimas 24 horas' }, 409) : json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(rows = OWN, access: unknown = { admin: true, repos: [] }) {
  return showPage(<OwnCard rows={rows} now={NOW} />, { snap: { me: 'ana', access, repos: [REPO], items: [], previews: [] } as unknown as Snapshot });
}
const open = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Dar seguimiento' }));

  return screen.findByRole('dialog');
};
const boxes = () => screen.getAllByRole('checkbox').map((b) => [b.querySelector('.t')?.textContent, b.getAttribute('aria-checked')]);

describe('Dar seguimiento', () => {
  it('offers each one its step, and chooses the ones worth sending', async () => {
    show();
    const dialog = await open();

    expect(boxes()).toEqual([
      ['Validar totales', 'true'],
      ['Aplicar cupones', 'false'],
      ['Convertir medidas', 'true'],
      ['Sumar el envío', 'false'],
    ]);
    expect(dialog.textContent).toContain('#16 · Recordar a luis y eva');
    expect(dialog.textContent).toContain('#8 · Volver a pedir review a luis');
    expect(dialog.textContent).toContain('No está marcado: sin commits nuevos desde su review.');
  });

  it('sends the chosen ones, says so on the list and does not offer them again', async () => {
    const { container, shell } = show();
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Convertir medidas/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Enviar 1 acción' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(sent).toEqual(['#16 remind']);
    expect(shell.toast).toHaveBeenCalledWith('Se envió 1 acción.');
    expect(container.textContent).toContain('recordatorio enviado a luis y eva');
    await open();
    expect(boxes().map(([title]) => title)).not.toContain('Validar totales');
  });

  it('keeps the one that could not be sent, with why', async () => {
    refuse = '#16';
    show();
    await open();

    fireEvent.click(screen.getByRole('button', { name: 'Enviar 2 acciones' }));
    await screen.findByText('ya se envió un recordatorio en las últimas 24 horas');

    expect(sent.sort()).toEqual(['#16 remind', '#8 ask-again']);
    expect(boxes()).toEqual([
      ['Validar totales', 'true'],
      ['Aplicar cupones', 'false'],
      ['Sumar el envío', 'false'],
    ]);
  });

  it('closes with Escape, without sending', async () => {
    show();
    await open();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('is not there with nothing to follow up on, nor for who cannot act', () => {
    show([OWN[4]!]);
    expect(screen.queryByRole('button', { name: 'Dar seguimiento' })).toBeNull();
    cleanup();

    show(OWN, { admin: false, repos: [{ repo: REPO, role: 'lectura', perms: [] }] });
    expect(screen.queryByRole('button', { name: 'Dar seguimiento' })).toBeNull();
  });
});
