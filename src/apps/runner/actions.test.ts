import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionRefused } from '@platform/actions/catalog.js';
import type { Loopback } from '@platform/actions/loopback.js';
import type { HereTrace, RemoteRun } from '@platform/runners/protocol.js';

vi.mock('@platform/runners/tree.js', () => ({ packTree: async () => ({ head: 'b'.repeat(40), branch: null, bundle: '' }) }));

const { startActions } = await import('./actions.js');

const run = (...names: string[]) =>
  ({ label: 'x', sha: 'b'.repeat(40), work: { actions: names.map((name) => ({ name, summary: '', inputSchema: {} })) } }) as unknown as RemoteRun;
const services = { up: vi.fn(), run: vi.fn(), close: vi.fn() };
const ask = vi.fn(async () => ({ status: 200, payload: { ok: true } }));
let actions: Loopback;

async function noted(names: string[], calls: Array<[string, object]>): Promise<HereTrace[]> {
  const traces: HereTrace[] = [];
  actions = await startActions(run(...names), '/repo', null, services as never, ask as never, (trace) => void traces.push(trace));
  for (const [name, input] of calls) await actions.call(name, input);

  return traces;
}

afterEach(async () => {
  await actions.close();
  vi.clearAllMocks();
});

describe('what the machine does itself', () => {
  it('is told however it ended, without what it answered', async () => {
    services.up.mockResolvedValue({ db: { 5432: 15_432 } });
    services.run.mockRejectedValueOnce(new ActionRefused('no hay un servicio cola')).mockRejectedValueOnce(new Error('se cayó'));

    const traces = await noted(
      ['services.up', 'services.run'],
      [
        ['services.up', { services: ['db'] }],
        ['services.run', { service: 'cola', command: 'ls' }],
        ['services.run', { service: 'db', command: 'ls' }],
      ],
    );

    expect(traces).toEqual([
      { name: 'services.up', outcome: 'ok', about: 'db' },
      { name: 'services.run', outcome: 'refused', error: 'no hay un servicio cola', about: 'cola: ls' },
      { name: 'services.run', outcome: 'error', error: 'se cayó', about: 'db: ls' },
    ]);
  });

  it('leaves what it asks for to the central node, which notes it', async () => {
    const traces = await noted(
      ['git.push'],
      [
        ['git.push', {}],
        ['services.up', { services: ['db'] }],
      ],
    );

    expect(traces).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(services.up).not.toHaveBeenCalled();
  });
});
