import { host } from '@platform/host/host.js';
import { hasBaseData, isData } from '@domains/runtime/seed-steps.js';
import { runsTogether, waitsFor } from '@domains/runtime/step-order.js';
import type { AppStep, AppUpOptions, StepTiming } from '@domains/runtime/types.js';
import { SHARED_DATA } from '@domains/runtime/box/definition.js';
import { baseCopyFor, saveBaseCopy } from './base-copy.js';
import { appDown, beginApp, readyStack } from './lifecycle.js';
import { runStep } from './steps.js';
import { timeSteps } from './timings.js';

// What the steps at `last` need before them, in order, and themselves.
function upTo(steps: AppStep[], last: number[]): AppStep[] {
  const waits = waitsFor(steps);
  const needed = new Set<number>();
  const add = (j: number) => {
    if (needed.has(j)) return;

    needed.add(j);
    waits[j]!.forEach(add);
  };
  last.forEach(add);

  return steps.filter((_, j) => needed.has(j));
}

// Makes the app's shared copy of its base data (base-copy.ts) in `dir`, a
// checkout of the main branch at `sha`: its steps up to the seed, from an
// empty base, and nothing of the app itself. `refresh`: even if there's one
// already. Everything it started is down when it ends.
export async function buildBaseCopy(
  dir: string,
  appName: string,
  opts: Pick<AppUpOptions, 'manifest' | 'as'> & { sha: string; refresh?: boolean },
): Promise<{ made: boolean; steps: StepTiming[] }> {
  const options: AppUpOptions = { instance: 'datos', ...(opts.manifest ? { manifest: opts.manifest } : {}), ...(opts.as ? { as: opts.as } : {}) };
  const begun = await beginApp(dir, appName, options);
  const { app, state, ctx, logFile } = begun;
  const { steps } = app;
  try {
    if (!hasBaseData(app)) throw new Error('el manifiesto no tiene un comando que cargue los datos base');

    const services = await readyStack(dir, begun, options);
    const run = { appName: SHARED_DATA, dir, state, logFile };
    const { key, exists } = await baseCopyFor(run, services);
    if (exists && !opts.refresh) return { made: false, steps: [] };

    const loading = steps.flatMap((step, i) => (isData(step) ? [i] : []));
    const timings = await timeSteps(steps, upTo(steps, loading), (step, signal) =>
      runStep(step, { appName, dir, state, ctx, logFile, signal, apart: runsTogether(steps) }),
    );
    await saveBaseCopy(run, services, key, opts.sha);

    return { made: true, steps: timings.filter((t) => t.outcome === 'ran') };
  } catch (error) {
    const said = await host()
      .fs.readFile(logFile, 'utf8')
      .catch(() => '');
    // The log goes with the checkout: its end stays with the error.
    throw Object.assign(error as Error, { output: said.slice(-4_000) });
  } finally {
    await appDown(dir);
  }
}
