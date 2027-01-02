// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { setProject } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient, S, SNAPSHOT_KEY } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { Today } from './Today.js';

// Invented data: two repos, a day of runs, a Linear cycle each.
const DATA = JSON.parse(readFileSync(join(import.meta.dirname, 'fixture.test.json'), 'utf8'));

// Its brief (#961): off, and nothing proposed.
const BRIEF = { can: true, enabled: false, dismissed: true, at: '08:00', next: '2026-10-22', conversation: null, today: false, unread: false, open: [] };

let today: unknown;
let brief: object = BRIEF;
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  today = DATA.today;
  brief = BRIEF;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(DATA.now) });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.pathname === '/api/brief') return json(brief);
      asked.push(url.pathname);
      return new Response(JSON.stringify(today), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(snap: Snapshot = DATA.snapshot) {
  const view = showPage(<Today />, { snap });
  // The shell draws again: another snapshot, another project in the sidebar.
  const redraw = (next: { snap?: Snapshot; project?: string }) =>
    act(() => {
      if (next.snap) queryClient.setQueryData(SNAPSHOT_KEY, next.snap);
      if (next.project !== undefined) setProject(next.project);
    });
  return { ...view, redraw };
}

describe('Hoy, in React', () => {
  it('draws the day, what waits on a person, the cycles and the runs', async () => {
    const { container } = show();
    expect(screen.getByText('Cargando…')).toBeTruthy();
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());
    expect(asked).toEqual(['/api/today']);
    expect(container.querySelector('.lead')?.textContent).toBe(
      'Miércoles, 21 de octubre · 1 agente trabajando, 1 issue espera una respuesta, 5 pull requests esperan tu review o tu merge.',
    );
    expect([...container.querySelectorAll('.tile .v')].map((e) => e.textContent)).toEqual(['11', '80%', '16 min']);
    expect(container.querySelectorAll('.tile')[1].querySelector('.d')?.textContent).toBe('8 de 10 terminadas, 3 con error, 1 sin cuota');
    // Four of ronin's five PRs, the one that waits longest first.
    expect(container.querySelectorAll('.att .arow')).toHaveLength(1 + 4 + 2);
    expect(container.querySelectorAll('.att .arow')[1].querySelector('.t')?.textContent).toBe('Cambio número 54 que espera una review');
    await waitFor(() => expect(container.querySelectorAll('.rcol .burn')).toHaveLength(2));
    expect(container.querySelectorAll('.lane')).toHaveLength(2);
    expect(container.querySelectorAll('.bar.fail')).toHaveLength(3);
  });

  it('shows the PRs whose checks fail, and which ones', async () => {
    const snap = structuredClone(DATA.snapshot) as Snapshot;
    const item = snap.items.find((i) => i.title === 'Cambio número 54 que espera una review')!;
    item.pr!.checks = [
      { name: 'lint', outcome: 'passed' },
      { name: 'e2e', outcome: 'failed' },
    ];

    const { container } = show(snap);
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());

    expect(screen.getByText('Pull requests del agente con checks fallando')).toBeTruthy();
    const row = screen.getByText(item.title).closest('.arow')!;
    expect(row.querySelector('.s')?.textContent).toContain('e2e');
    expect(row.querySelector('.s')?.textContent).not.toContain('lint');
    expect(container.querySelector('.lead')?.textContent).toContain('1 con checks fallando, 4 pull requests esperan');
  });

  it('shows the reviews asked of the person and their own, each pull request once', async () => {
    const snap = structuredClone(DATA.snapshot) as Snapshot;
    const agent = snap.items.find((i) => i.title === 'Cambio número 54 que espera una review')!;
    const row = { repo: agent.repo, since: DATA.now };
    snap.reviews = {
      asked: [{ ...row, id: `${agent.repo}#900`, number: 900, title: 'La review que me pidieron', author: 'carla', files: 2 }],
      own: [
        { ...row, id: `${agent.repo}#${agent.pr!.number}`, number: agent.pr!.number, title: agent.title, state: 'waiting', who: ['luis'] },
        { ...row, id: `${agent.repo}#901`, number: 901, title: 'Un cambio mío', state: 'unasked', who: [] },
      ],
      repos: [],
      loads: {},
    };

    const { container } = show(snap);
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());

    expect(container.querySelector('.lead')?.textContent).toContain('1 review te espera, 4 pull requests esperan');
    expect(container.querySelector('.arow .t')?.textContent).toBe('La review que me pidieron');
    expect(screen.getAllByText(agent.title)).toHaveLength(1);
    expect(screen.getByText(/espera a luis/)).toBeTruthy();
    expect(screen.getByText('Un cambio mío')).toBeTruthy();
  });

  it('opens an item, a run, all of ronin PRs, and filters by a project', async () => {
    const { container, shell } = show();
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());
    fireEvent.click(screen.getByText('El pie de página se corta en el teléfono'));
    expect(shell.openItem).toHaveBeenCalledWith('acme/tienda#42');
    fireEvent.click(screen.getByText('Ver los 5 →'));
    expect(container.querySelectorAll('.att .arow')).toHaveLength(1 + 5 + 2);
    fireEvent.click(container.querySelector('.bar.live')!);
    expect(shell.openRun).toHaveBeenCalledWith('acme/tienda#41', expect.stringMatching(/^r-acme\/tienda-41-/));
    fireEvent.click(await screen.findByRole('button', { name: /Checkout/ }));
    expect(screen.getByRole('button', { name: /Checkout/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('draws again when the shell does', async () => {
    const { container, redraw } = show();
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());
    redraw({ project: 'p1' });
    expect((await screen.findByRole('button', { name: /Checkout/ })).getAttribute('aria-pressed')).toBe('true');
    redraw({ snap: DATA.emptySnap });
    // TanStack Query tells its observers on the next turn.
    await waitFor(() => expect(container.querySelector('.lead')?.textContent).toContain('ningún agente trabajando.'));
    expect(container.querySelector('.card h2 .n')).toBeNull();
  });

  it('shows a cycle day under the pointer', async () => {
    const { container } = show();
    await waitFor(() => expect(container.querySelector('.burn')).not.toBeNull());
    const burn = container.querySelector('.burn')!;
    burn.querySelector('svg')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 180, right: 400, bottom: 180, x: 0, y: 0, toJSON() {} });
    fireEvent.pointerMove(burn.querySelector('.hit')!, { clientX: 28 });
    expect(burn.querySelector('.btip')?.textContent).toBe('13 oct10 en el ciclo0 hechos');
    expect(burn.querySelector<HTMLElement>('.btip')!.hidden).toBe(false);
    fireEvent.pointerLeave(burn.querySelector('.hit')!);
    expect(burn.querySelector<HTMLElement>('.btip')!.hidden).toBe(true);
  });

  it('names a blocked work of another tracker by its key: it has no issue number', async () => {
    const work = {
      id: 'tienda/TIE-31',
      repo: 'acme/tienda',
      key: 'TIE-31',
      kind: 'issue',
      title: 'El total no suma el envío',
      status: 'blocked',
      github: 'open',
      runs: 1,
      listed: true,
      block: { reason: 'falta saber si el envío lleva impuesto', at: '2026-10-21T12:00:00.000Z' },
      linear: { id: 'TIE-31', url: 'https://linear.app/x', state: 'In Progress' },
    };
    // The repo's own issue keeps its «#», though its workspace names issues by key.
    const own = { ...work, id: 'acme/tienda#22', key: undefined, number: 22, linear: undefined, block: { ...work.block, reason: 'falta el diseño' } };
    const linear = {
      change: { one: 'pull request', many: 'pull requests', article: 'el', prefix: '#' },
      issue: { one: 'issue', many: 'issues', article: 'el', prefix: '' },
    };
    const { container } = show({ ...DATA.snapshot, items: [work, own], vocabulary: { 'acme/tienda': linear } } as Snapshot);

    await waitFor(() => expect(container.querySelector('.att .arow')).not.toBeNull());
    const rows = [...container.querySelectorAll('.att .arow .s')].slice(0, 2).map((r) => r.textContent);

    expect(rows[0]).toMatch(/TIE-31 · falta saber si el envío lleva impuesto$/);
    expect(rows[0]).not.toContain('#');
    expect(rows[1]).toMatch(/#22 · falta el diseño$/);
  });

  it('says when there is nothing', async () => {
    today = DATA.empty;
    const { container } = show(DATA.emptySnap);
    await waitFor(() => expect(container.querySelector('.tiles')).not.toBeNull());
    expect(container.querySelector('.hgrid.one')).not.toBeNull();
    expect(screen.getByText('Ninguna corrida de agentes en las últimas 12 horas.')).toBeTruthy();
    expect(screen.getAllByText('Ninguno.')).toHaveLength(2);
  });

  it('has the issues its brief proposed among what waits, and a row that leads to it (#961)', async () => {
    // Arrange
    const proposal = (id: string, title: string) => ({
      id,
      title,
      repo: 'northwind/shoppingcart',
      body: '',
      reason: '',
      status: 'open',
      at: DATA.now,
      canDecide: true,
    });
    const conversation = '0c000000-0000-4000-8000-000000000001';
    brief = { ...BRIEF, enabled: true, conversation, today: true, unread: true, open: [proposal('a', 'El pago falla'), proposal('b', 'El reporte se corta')] };

    // Act
    const { container } = show();
    const row = await waitFor(() => screen.getByText('El pago falla').closest('button')!);

    // Assert
    expect(row.textContent).toContain('Y otro más · del resumen');
    expect(container.querySelector('.bf-row')?.textContent).toBe('Resumen de hoy2 issues por decidir');
    await waitFor(() => expect(S.chat.conversation).toBe(conversation));
  });
});
