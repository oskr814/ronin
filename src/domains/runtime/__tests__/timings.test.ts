import { describe, it, expect } from 'vitest';
import { stepTimingsOf, timeStep, timeSteps } from '../app/timings.js';
import type { AppStep, StepTiming } from '@domains/runtime/types.js';

// A clock that moves only when a step says so.
function fakeClock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const compose: AppStep = { compose: 'up' };
const install: AppStep = { run: 'pnpm install', name: 'dependencias' };
const web: AppStep = { name: 'web', start: 'vite' };
const ready: AppStep = { wait: 'http://127.0.0.1:{{port.web}}' };

describe('timeSteps', () => {
  it('times each step it runs, in the manifest order, and tells the rest as skipped', async () => {
    const clock = fakeClock();
    const took: Record<string, number> = { compose: 165_000, web: 2_000 };
    const ran: string[] = [];

    const timings = await timeSteps(
      [compose, install, web],
      [web, compose],
      async (step) => {
        const label = 'compose' in step ? 'compose' : 'web';
        ran.push(label);
        clock.advance(took[label]);
      },
      clock.now,
    );

    expect(ran).toEqual(['compose', 'web']);
    expect(timings).toEqual([
      { step: 'compose', ms: 165_000, outcome: 'ran' },
      { step: 'dependencias', ms: 0, outcome: 'skipped' },
      { step: 'web', ms: 2_000, outcome: 'ran' },
    ]);
  });

  it('stops at the step that fails, and carries on its error how far it got', async () => {
    const clock = fakeClock();
    const failure = new Error('pnpm install falló');

    const run = timeSteps(
      [compose, install, web, ready],
      [compose, install, web, ready],
      async (step) => {
        clock.advance(1_000);
        if (step === install) throw failure;
      },
      clock.now,
    );

    await expect(run).rejects.toBe(failure);
    expect(stepTimingsOf(failure)).toEqual([
      { step: 'compose', ms: 1_000, outcome: 'ran' },
      { step: 'dependencias', ms: 1_000, outcome: 'failed' },
      { step: 'web', ms: 0, outcome: 'skipped' },
      { step: 'http://127.0.0.1:{{port.web}}', ms: 0, outcome: 'skipped' },
    ]);
  });

  it('runs a step that is not in the manifest after it', async () => {
    const extra: AppStep = { run: 'pnpm migrate' };

    const timings = await timeSteps([compose], [extra], async () => {});

    expect(timings.map((t) => [t.step, t.outcome])).toEqual([
      ['compose', 'skipped'],
      ['pnpm migrate', 'ran'],
    ]);
  });
});

describe('timeSteps with `after` (#1566)', () => {
  const migrate: AppStep = { run: 'migrar', name: 'migrar' };
  const early: AppStep = { ...install, after: [] };
  const build: AppStep = { run: 'compilar', name: 'compilar', after: ['dependencias'] };
  const serve: AppStep = { ...web, after: ['migrar', 'compilar'] };
  const steps = [compose, migrate, early, build, serve];
  const nameOf = (step: AppStep) => ('compose' in step ? 'compose' : step.name!);

  // Each step ends when the test says so.
  function byHand(all: AppStep[], toRun = all) {
    const log: string[] = [];
    const ends = new Map<string, { ok: () => void; fail: (error: Error) => void }>();
    const done = timeSteps(all, toRun, (step, signal) => {
      log.push(nameOf(step));

      return new Promise<void>((ok, fail) => {
        ends.set(nameOf(step), { ok, fail });
        if ('wait' in step) signal.addEventListener('abort', () => fail(signal.reason));
      });
    });
    done.catch(() => {});
    const settle = () => new Promise((r) => setImmediate(r));

    return {
      log,
      done,
      start: settle,
      end: async (name: string) => (ends.get(name)!.ok(), settle()),
      fail: async (name: string, error: Error) => (ends.get(name)!.fail(error), settle()),
    };
  }

  it('starts each once the ones it names are done, and tells them in the manifest order', async () => {
    const run = byHand(steps);
    await run.start();
    const first = [...run.log];

    await run.end('dependencias');
    await run.end('compilar');
    const waiting = [...run.log];
    await run.end('compose');
    await run.end('migrar');
    await run.end('web');

    expect(first).toEqual(['compose', 'dependencias']);
    expect(waiting).toEqual(['compose', 'dependencias', 'compilar']);
    expect(run.log).toEqual(['compose', 'dependencias', 'compilar', 'migrar', 'web']);
    expect((await run.done).map((t) => t.step)).toEqual(['compose', 'migrar', 'dependencias', 'compilar', 'web']);
  });

  it('waits through a step it does not run again', async () => {
    const run = byHand(steps, [early, serve]);
    await run.start();
    const first = [...run.log];

    await run.end('dependencias');

    expect(first).toEqual(['dependencias']);
    expect(run.log).toEqual(['dependencias', 'web']);
  });

  it('starts nothing else when one fails, cuts the waits, and lets the ones going on end', async () => {
    const failure = new Error('compose falló');
    const wait: AppStep = { wait: 'http://x', name: 'espera', after: [] };
    const run = byHand([...steps, wait]);
    let ended = false;
    void run.done.catch(() => (ended = true));
    await run.start();

    await run.fail('compose', failure);
    const before = ended;
    await run.end('dependencias');

    expect(before).toBe(false);
    await expect(run.done).rejects.toBe(failure);
    expect(stepTimingsOf(failure)!.map((t) => [t.step, t.outcome])).toEqual([
      ['compose', 'failed'],
      ['migrar', 'skipped'],
      ['dependencias', 'ran'],
      ['compilar', 'skipped'],
      ['web', 'skipped'],
      ['espera', 'skipped'],
    ]);
  });
});

describe('timeStep', () => {
  it('adds what it took to the timings, failed or not', async () => {
    const clock = fakeClock();
    const timings: StepTiming[] = [];
    const failure = new Error('no respondió');

    await timeStep('baseUrl', async () => void clock.advance(3_000), timings, clock.now);
    const failed = timeStep(
      'baseUrl',
      async () => {
        clock.advance(120_000);
        throw failure;
      },
      timings,
      clock.now,
    );

    await expect(failed).rejects.toBe(failure);
    expect(timings).toEqual([
      { step: 'baseUrl', ms: 3_000, outcome: 'ran' },
      { step: 'baseUrl', ms: 120_000, outcome: 'failed' },
    ]);
    expect(stepTimingsOf(failure)).toEqual(timings);
  });

  it('has nothing to say of an error that did not come from a step', () => {
    const outside = new Error('otra cosa');

    const timings = [stepTimingsOf(outside), stepTimingsOf('texto'), stepTimingsOf(null)];

    expect(timings).toEqual([undefined, undefined, undefined]);
  });
});
