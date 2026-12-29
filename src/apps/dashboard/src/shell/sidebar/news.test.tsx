// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// How each issue stands, and what the person hasn't seen of it, with invented data.
const REPO = 'northwind/shoppingcart';
const AT = new Date(Date.now() - 12 * 60_000).toISOString();
const issue = (number: number, title: string, fields: object) => ({
  id: `${REPO}#${number}`,
  repo: REPO,
  number,
  kind: 'issue',
  title,
  status: 'waiting',
  github: 'open',
  runs: 1,
  listed: true,
  ...fields,
});
const pr = (number: number) => ({ number, author: 'ronin-agent', isDraft: false, reviewDecision: '', checks: [] });
const ITEMS = [
  issue(1, 'El total no suma el envío', { pr: pr(20), stage: 'review', note: 'esperando review en #20', news: { kind: 'done', at: AT } }),
  issue(2, 'El buscador ignora las tildes', { pr: pr(21), stage: 'approved', note: 'aprobado, falta el merge de #21', news: { kind: 'reply', at: AT } }),
  issue(3, 'Cupones acumulables', {
    pr: pr(22),
    stage: 'checks-failed',
    note: 'checks fallando en #22',
    slices: [
      { index: 0, title: 'Modelo', prNumber: 19, status: 'merged' },
      { index: 1, title: 'Carrito', prNumber: 22, status: 'open' },
    ],
  }),
];
let posted: Array<[string, unknown]> = [];

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  posted = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const snap = {
    me: 'ana',
    access: { admin: true, repos: [] },
    ronin: 'ronin-agent',
    pedidos: [],
    pedidosTotal: 0,
    reunionesPorRevisar: 0,
    repos: [REPO],
    runner: { slots: { used: 0, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
    usage: [],
    items: ITEMS,
    previews: [],
    github: [],
    apps: {},
    linear: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = decodeURIComponent(new URL(String(input), 'http://x').pathname);
      if (path.endsWith('/seen')) posted.push([path, JSON.parse(String(init?.body))]);
      const body = path === '/api/snapshot' ? snap : path === '/api/follows' ? { follows: [] } : /^\/api\/items\/[^/]+\/[^/]+$/.test(path) ? { runs: [] } : {};

      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  history.replaceState(null, '', '/');
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('#shell:not([hidden])')).not.toBeNull());
}
const row = (n: number) => document.querySelector<HTMLElement>(`#tree .item[data-id="${REPO}#${n}"]`)!;
const icon = (n: number) => row(n).querySelector('.st-ic')?.getAttribute('aria-label');

describe('how each issue stands, and what is new of it', () => {
  it('draws a different icon for each thing it waits for, also with parts, and says it once', async () => {
    await open();

    expect([icon(1), icon(2), icon(3)]).toEqual(['Espera review', 'Aprobado: falta el merge', 'Checks fallando']);
    expect(row(3).querySelector('.sub')?.textContent).toBe('#3 · checks fallando en #22');
    expect(row(1).querySelector('.last')).toBeNull();
  });

  it('marks what ended until its page is opened, and an answer until the chat is read', async () => {
    // Arrange
    await open();
    const before = [1, 2, 3].map((n) => row(n).querySelector('.news-tag')?.textContent);

    // Act
    fireEvent.click(row(1));
    await waitFor(() => expect(row(1).querySelector('.news-tag')).toBeNull());
    fireEvent.click(row(2));
    await waitFor(() => expect(posted).toHaveLength(2));

    // Assert
    expect(before).toEqual(['Terminó', 'Respondió', undefined]);
    expect(posted[0]).toEqual([`/api/items/${REPO}#1/seen`, { at: AT }]);
    expect(row(2).querySelector('.news-tag')?.textContent).toBe('Respondió');
  });

  it('tells all of it when an icon is pointed at, folded too', async () => {
    // Arrange
    localStorage.setItem('ronin-rail', '1');
    await open();
    const button = document.querySelector<HTMLElement>('.rail-repo [aria-label="El total no suma el envío"]')!;

    // Act
    fireEvent.pointerMove(button);
    const folded = document.getElementById('tip')!.textContent;
    fireEvent.pointerLeave(button);
    const hidden = document.getElementById('tip')!.style.opacity;
    fireEvent.pointerMove(row(3).querySelector('.st-mark')!);

    // Assert
    expect(folded).toBe('El total no suma el envío\nEsperando review en #20\nSin ver: terminó hace 12m');
    expect(button.querySelector('.news-dot')).not.toBeNull();
    expect(hidden).toBe('0');
    expect(document.getElementById('tip')!.textContent).toBe('Cupones acumulables\nChecks fallando en #22\n1 de 2 partes mergeadas');
  });
});
