// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { type ItemRun, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { commandsKey, loadRuns, runKey } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import { type ItemRead, itemRead, transcriptOpen } from '@apps/dashboard/src/pages/item/test-view.js';

// Corridas: the list, the same for every run, and a run's transcript in it.

const NOW = Date.parse('2026-12-23T15:00:00');
const at = (min: number) => new Date(NOW - min * 60e3).toISOString();
const run = (runId: string, over: Partial<ItemRun> = {}) =>
  ({
    runId,
    repo: 'acme/tienda',
    taskType: 'implement-slice',
    label: '',
    account: 'cuenta-a',
    worktree: '/w/tienda-41',
    startedAt: at(60),
    endedAt: at(48),
    durationMs: 12 * 60e3,
    state: 'ok',
    steps: 4,
    skill: 'implement',
    ...over,
  }) as ItemRun;
const going = { endedAt: undefined, durationMs: undefined, state: 'running' } as const;
const group = 'preview:42:1';
const data = run('r2', { group, taskType: 'prepare-preview-data', skill: 'prepare-data', startedAt: at(4), ...going });
const manifest = run('r1', { group, taskType: 'preview-app-manifest', skill: 'app-manifest', startedAt: at(9), endedAt: at(7), durationMs: 2 * 60e3 });
const preview: ItemCommand = {
  id: '7',
  repo: 'acme/tienda',
  number: 42,
  workId: null,
  kind: 'preview',
  args: {},
  requestedBy: 'ana-dev',
  status: 'running',
  messages: [{ text: 'Preview en camino.', at: at(10) }],
  runId: 'r1',
  runIds: ['r1', 'r2'],
  stages: [
    { kind: 'app-up', text: 'Levantando la aplicación con el código de `a41c9e2`.', startedAt: at(10), endedAt: at(9), error: 'El paso `web` no arrancó' },
    { kind: 'app-up', text: 'Levantando la aplicación con el manifiesto ajustado.', startedAt: at(7), endedAt: at(4), error: null },
  ],
  error: null,
  createdAt: at(10),
  startedAt: at(10),
  finishedAt: null,
};
type Lines = Array<{ type: string; text?: string; name?: string; summary?: string }>;

function show(read: ItemRead, { commands = [], lines = {} }: { commands?: ItemCommand[]; lines?: Record<string, Lines> } = {}) {
  const shown = itemRead(read);
  const reads = (read.runs ?? []).map((r): [string[], unknown] => [runKey(r.runId), { runId: r.runId, summary: r, lines: lines[r.runId] ?? [], from: 0 }]);
  const view = showPage(<Item id={shown.id} />, {
    shell: testShell(),
    snap: shown.snap,
    data: [...shown.data, ...reads, [commandsKey(shown.id), commands]],
  });

  return { ...view, id: shown.id };
}
const rows = (container: HTMLElement) => [...container.querySelectorAll('.hist .hrow')];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
    },
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the list of runs', () => {
  it('says the same of each: what it was, how it ended if not well, when and how long', () => {
    const failed = run('r0', { taskType: 'review-pr', state: 'error', error: 'El modelo no respondió', startedAt: at(24 * 60) });

    const { container } = show({ doc: 'corridas', runs: [run('r1'), failed] });

    expect(rows(container).map((row) => row.textContent)).toEqual([expect.stringMatching(/14:00 · 12 min$/), expect.stringMatching(/fall.*15:00 · 12 min$/)]);
    expect(rows(container)[0]!.querySelector('.st')).toBeNull();
    expect([...container.querySelectorAll('.hist h3')].map((h) => h.textContent)).toEqual(['Hoy', 'Ayer']);
    expect(container.querySelector('.hist')?.textContent).not.toContain('cuenta-a');
  });

  it('says the model and effort of each, and those of a preview once, in the order they ran', () => {
    const step = { group, model: 'sonnet', effort: 'medium' };
    const runs = [
      run('r5', { ...step, taskType: 'prepare-preview-data', model: 'opus', effort: 'high' }),
      run('r4', { ...step, taskType: 'preview-app-manifest' }),
      run('r3', { ...step, taskType: 'preview-app-manifest' }),
      run('r2', { model: 'opus', effort: 'high' }),
      run('r1', { model: 'haiku' }),
      run('r0'),
    ];

    const { container } = show({ doc: 'corridas', runs });

    expect(rows(container).map((row) => row.querySelector('.by')?.textContent)).toEqual(['sonnet · medium, opus · high', 'opus · high', 'haiku', undefined]);
  });

  it('lists a preview once, going on, without its answers, and leaves out what used no agent', () => {
    const stop: ItemCommand = { ...preview, id: '8', kind: 'preview-stop', status: 'done', runId: null, runIds: [], stages: [] };

    const { container } = show({ doc: 'corridas', runs: [data, manifest] }, { commands: [stop, preview] });

    expect(rows(container)).toHaveLength(1);
    expect(rows(container)[0]!.textContent).toMatch(/^Preview.*en curso/);
    expect(container.querySelector('.hist .cmd')).toBeNull();
  });

  it('says a preview goes on between an agent and the next, and that it failed though its agents did well', () => {
    const { container } = show({ doc: 'corridas', runs: [manifest] }, { commands: [preview] });
    const between = rows(container)[0]!.textContent;
    cleanup();
    resetShell();
    const over = { ...preview, status: 'failed' as const, error: 'No levantó', finishedAt: at(1) };

    const { container: after } = show({ doc: 'corridas', runs: [manifest] }, { commands: [over] });

    expect(between).toContain('en curso');
    expect(rows(after)[0]!.querySelector('.st.crit')).not.toBeNull();
    expect(rows(after)[0]!.textContent).toMatch(/9 min$/);
  });
});

describe("a run's transcript", () => {
  it('opens in its tab, under the head, with its skill, and goes back to the list', async () => {
    const { container } = show({ doc: 'corridas', runs: [run('r1')] }, { lines: { r1: [{ type: 'text', text: 'Busco el total.' }] } });

    fireEvent.click(rows(container)[0]!);
    await transcriptOpen();
    const tab = container.querySelector('.doctab[aria-selected="true"]')?.textContent;
    const skill = container.querySelector('.tx-head .skill-tag')?.textContent;
    const said = container.querySelector('.tx')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: '← Corridas' }));

    expect(tab).toMatch(/^Corridas/);
    expect(container.querySelector('.head')).not.toBeNull();
    expect(skill).toBe('implement');
    expect(said).toContain('Busco el total.');
    expect(rows(container)).toHaveLength(1);
  });

  it("reads a preview whole: each part under its bar, in order, with its skill if an agent's", async () => {
    const { container, id } = show(
      { doc: 'corridas', runs: [data, manifest] },
      { commands: [preview], lines: { r1: [{ type: 'text', text: 'Cambio el puerto.' }], r2: [{ type: 'text', text: 'Creo los pedidos.' }] } },
    );

    fireEvent.click(rows(container)[0]!);
    await transcriptOpen();
    const parts = [...container.querySelectorAll('.tx-part')];

    expect(id).toBe('acme/tienda#41');
    expect(parts.map((part) => [part.querySelector('h3')?.textContent, part.querySelector('.skill-tag')?.textContent])).toEqual([
      ['Levantar la aplicación', undefined],
      ['Ajustar el arranque', 'app-manifest'],
      ['Levantar la aplicación', undefined],
      ['Datos de preview', 'prepare-data'],
    ]);
    expect(parts[0]!.querySelector('.out')?.textContent).toContain('no arrancó');
    expect(parts.map((part) => part.classList.contains('on'))).toEqual([false, false, false, true]);
    expect(parts[3]!.textContent).toContain('Creo los pedidos.');
  });

  it('writes paths from the checkout and code as code, without the answer that is for ronin to read', async () => {
    const lines = [
      { type: 'text', text: 'Leo `/w/tienda-41/src/total.ts`.' },
      { type: 'tool', name: 'Read', summary: '/w/tienda-41/src/total.ts' },
      { type: 'text', text: '{"ok": true}' },
    ];
    const { container } = show({ doc: 'corridas', runs: [run('r1')] }, { lines: { r1: lines } });

    fireEvent.click(rows(container)[0]!);
    await transcriptOpen();

    expect(container.querySelector('.tx .say code')?.textContent).toBe('src/total.ts');
    expect(container.querySelector('.tx .step .arg')?.textContent).toBe('src/total.ts');
    expect(container.querySelector('.tx')?.textContent).not.toContain('"ok"');
  });

  it('gives way to the tab chosen', async () => {
    const { container } = show({ doc: 'corridas', runs: [run('r1')] });
    fireEvent.click(rows(container)[0]!);
    await transcriptOpen();

    fireEvent.click(screen.getByRole('tab', { name: /^Issue/ }));

    expect(container.querySelector('.tx-head')).toBeNull();
  });

  it('says who asked for it over what it did outside, as the API gives the run', async () => {
    const lines = [
      { type: 'run_start', runId: 'r1', askedBy: 'ana-dev' },
      { type: 'action', name: 'pr.create', outcome: 'ok', about: 'Cupones' },
      { type: 'run_end', state: 'ok' },
    ];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const body = String(input) === '/api/runs/r1' ? { summary: run('r1'), lines } : { runs: [run('r1')], commands: [] };

      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    });
    const { container } = show({ doc: 'corridas', runs: [run('r1')] });

    fireEvent.click(rows(container)[0]!);

    await vi.waitFor(() => expect(container.querySelector('.did')?.textContent).toContain('A pedido de ana-dev'));
    expect(container.querySelector('.did')?.textContent).toContain('Cupones');
  });
});

it('opens a run from anywhere on the item in Corridas', async () => {
  const { container, id } = show({ doc: 'issue', runs: [run('r1')] });

  await vi.waitFor(() => showRun(id, 0, 'tx'));

  await vi.waitFor(() => expect(container.querySelector('.tx-head h2')).not.toBeNull());
  expect(container.querySelector('.doctab[aria-selected="true"]')?.textContent).toMatch(/^Corridas/);
});

describe('the runs from before the last 14 days', () => {
  const old = run('r0', { taskType: 'review-pr', startedAt: at(40 * 24 * 60), endedAt: at(40 * 24 * 60 - 12) });
  const lastYear = run('r-1', { startedAt: '2025-11-02T10:00:00', endedAt: '2025-11-02T10:12:00' });
  let asked: string[];
  let answer: (url: string) => Response;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const askOlder = () => fireEvent.click(screen.getByRole('button', { name: 'Ver las anteriores' }));

  beforeEach(() => {
    asked = [];
    answer = () => reply({ runs: [old, lastYear], more: false });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      if (url.includes('/older-runs')) return answer(url);
      if (url === '/api/runs/r0')
        return reply({ summary: old, lines: [{ type: 'action', name: 'pr.create', outcome: 'ok', about: 'Cupones' }, { type: 'steps_gone' }] });
      if (url.startsWith('/api/items/')) return reply({ runs: [run('r2'), run('r1')], commands: [] });

      return reply({ error: 'no está' }, 404);
    });
  });

  it('are read only when asked for, in the same list', async () => {
    const { container } = show({ doc: 'corridas', runs: [run('r1')] });
    const before = asked.filter((url) => url.includes('older-runs'));

    askOlder();
    await vi.waitFor(() => expect(rows(container)).toHaveLength(3));

    expect(before).toEqual([]);
    expect([...container.querySelectorAll('.hist h3')].map((h) => h.textContent)).toEqual(['Hoy', '13 nov', '2 nov 2025']);
    expect(screen.queryByRole('button', { name: 'Ver las anteriores' })).toBeNull();
  });

  it('say what they did outside and that their steps are gone, and stay open when a new run starts', async () => {
    const { container, id } = show({ doc: 'corridas', runs: [run('r1')] });
    askOlder();
    await vi.waitFor(() => expect(rows(container)).toHaveLength(3));

    fireEvent.click(rows(container)[1]!);
    await vi.waitFor(() => expect(container.querySelector('.tx')?.textContent).toContain('Cupones'));
    const said = container.querySelector('.tx')?.textContent;
    const title = container.querySelector('.tx-head h2')?.textContent;
    await loadRuns(id);

    expect(said).toContain('Los pasos de esta corrida ya no están');
    await vi.waitFor(() => expect(container.querySelector('.tx')?.textContent).toContain('Cupones'));
    expect(container.querySelector('.tx-head h2')?.textContent).toBe(title);
  });

  it('come a page at a time, and a page that failed keeps the ones before it', async () => {
    answer = (url) => (url.endsWith('/older-runs') ? reply({ runs: [old], more: true }) : reply({ error: 'la base no responde' }, 503));
    const { container } = show({ doc: 'corridas', runs: [run('r1')] });
    askOlder();
    await vi.waitFor(() => expect(rows(container)).toHaveLength(2));

    askOlder();
    await vi.waitFor(() => expect(container.querySelector('.hist')?.textContent).toContain('la base no responde'));
    const afterFailing = rows(container).length;
    answer = () => reply({ runs: [lastYear], more: false });
    askOlder();
    await vi.waitFor(() => expect(rows(container)).toHaveLength(3));

    expect(afterFailing).toBe(2);
    expect(asked.at(-1)).toContain('/older-runs?after=r0');
    expect(screen.queryByRole('button', { name: 'Ver las anteriores' })).toBeNull();
  });

  it('can be asked for again when they could not be read, and say when there are none', async () => {
    answer = () => reply({ error: 'la base no responde' }, 503);
    const { container } = show({ doc: 'corridas', runs: [] });

    askOlder();
    await vi.waitFor(() => expect(container.querySelector('.hist')?.textContent).toContain('la base no responde'));
    answer = () => reply({ runs: [], more: false });
    askOlder();

    await vi.waitFor(() => expect(container.querySelector('.hist')?.textContent).toContain('No hay corridas anteriores.'));
  });
});
