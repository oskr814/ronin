// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The agent working on a part of a spec whose parts are a project's issues, with invented data.
const REPO = 'northwind/shoppingcart';
const SPEC = 'northwind/ENG-1';
const part = (n: number) => `northwind/ENG-${n}`;
const spec = (sliceIndex?: number) => ({
  id: SPEC,
  repo: REPO,
  key: 'ENG-1',
  kind: 'issue',
  title: 'Cupones',
  status: 'running',
  github: 'open',
  runs: 1,
  listed: true,
  lastRun: { runId: 'r1', repo: REPO, taskType: 'implement-slice', state: 'running', startedAt: new Date().toISOString(), sliceIndex },
  slices: [2, 3].map((n, index) => ({ index, title: `Parte ${n}`, prNumber: null, status: 'pending', issue: { id: part(n), key: `ENG-${n}`, url: '' } })),
});
const PROJECT = {
  id: 'project:1',
  repo: REPO,
  key: null,
  title: 'Cupones acumulables',
  term: { one: 'proyecto', many: 'proyectos' },
  finished: false,
  issues: [2, 3].map((n) => ({ item: part(n), key: `ENG-${n}`, title: `Parte ${n}`, open: true, done: false, changes: [] })),
  specs: [{ item: SPEC, key: 'ENG-1', title: 'Cupones' }],
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(item: object) {
  const snap = {
    me: 'ana',
    access: { admin: true, repos: [] },
    ronin: 'ronin-agent',
    pedidos: [],
    pedidosTotal: 0,
    reunionesPorRevisar: 0,
    repos: [REPO],
    runner: { slots: { used: 1, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
    usage: [],
    items: [item],
    projects: [PROJECT],
    previews: [],
    github: [],
    apps: {},
    linear: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = path === '/api/snapshot' ? snap : path === '/api/follows' ? { follows: [] } : {};

      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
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
const spins = (selector: string) => document.querySelector(selector)!.querySelector('.dot.live') !== null;
const PROJECT_ROW = `#tree .item[data-id="${PROJECT.id}"]`;
const kid = (n: number) => `#tree .kid[data-id="${part(n)}"]`;

describe('an agent on a part of a project', () => {
  it('spins on the part it works on, and on the project once folded', async () => {
    // Arrange
    await open(spec(1));
    const unfolded = [PROJECT_ROW, kid(2), kid(3)].map(spins);

    // Act
    fireEvent.click(document.querySelector('.proj-fold')!);
    await waitFor(() => expect(document.querySelector(kid(3))).toBeNull());

    // Assert
    expect(unfolded).toEqual([false, false, true]);
    expect(spins(PROJECT_ROW)).toBe(true);
  });

  it('spins on the project when the run is of no part in particular', async () => {
    await open(spec());

    expect([PROJECT_ROW, kid(2), kid(3)].map(spins)).toEqual([true, false, false]);
  });

  it('spins on the project in the folded sidebar', async () => {
    localStorage.setItem('ronin-rail', '1');

    await open(spec(1));

    expect(spins('.rail-repo [aria-label="Cupones acumulables"]')).toBe(true);
  });
});
