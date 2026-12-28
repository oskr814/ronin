import type { AppStep, StepTiming } from '@domains/runtime/types.js';
import { waitsFor } from '@domains/runtime/step-order.js';
import { stepLabel } from './steps.js';

// How long each step of a run of the app took (AppSession.steps): what a
// preview keeps to show where its time went. A run that fails still says
// it, on its error (stepTimingsOf).

const TIMINGS = 'stepTimings';

function withStepTimings(error: unknown, timings: StepTiming[]): unknown {
  if (typeof error === 'object' && error !== null) Object.assign(error, { [TIMINGS]: [...timings] });

  return error;
}

// The steps a run that failed got through, the failed one last; undefined
// for an error that didn't come from one.
export function stepTimingsOf(error: unknown): StepTiming[] | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const timings = (error as Record<string, unknown>)[TIMINGS];
  return Array.isArray(timings) ? (timings as StepTiming[]) : undefined;
}

// Runs `run` and adds to `timings` how long it took, as `step`: `skipped`
// when `run` says it had nothing to do (its data came from a copy). A
// failure is added too, and carried on the error with everything before it.
export async function timeStep(step: string, run: () => Promise<void | 'skipped'>, timings: StepTiming[], now: () => number = Date.now): Promise<void> {
  const started = now();
  let done: void | 'skipped';
  try {
    done = await run();
  } catch (error) {
    timings.push({ step, ms: now() - started, outcome: 'failed' });
    throw withStepTimings(error, timings);
  }

  timings.push({ step, ms: now() - started, outcome: done === 'skipped' ? 'skipped' : 'ran' });
}

// Runs `toRun`, each once the ones it waits for are done (step-order.ts),
// and times them, told in the manifest's order. The rest of `all` are
// `skipped`, and so is every step not started when one fails: the ones going
// on end first, so nothing still runs when the app is taken down, and
// `signal` tells the waits not to wait any more. A step to run that isn't in
// `all` goes after it.
export async function timeSteps(
  all: AppStep[],
  toRun: AppStep[],
  run: (step: AppStep, signal: AbortSignal) => Promise<void | 'skipped'>,
  now: () => number = Date.now,
): Promise<StepTiming[]> {
  const order = [...all, ...toRun.filter((step) => !all.includes(step))];
  const waits = waitsFor(order);
  const stop = new AbortController();
  const timings: StepTiming[] = order.map((step) => ({ step: stepLabel(step), ms: 0, outcome: 'skipped' }));
  let failure: { error: unknown } | null = null;

  const ended: Array<Promise<void>> = [];
  for (const [i, step] of order.entries()) {
    const one = async () => {
      await Promise.all(waits[i]!.map((j) => ended[j]));
      if (failure || !toRun.includes(step)) return;

      const own: StepTiming[] = [];
      try {
        await timeStep(stepLabel(step), () => run(step, stop.signal), own, now);
      } catch (error) {
        // Cut short by the one that failed: it didn't.
        if (stop.signal.aborted && error === stop.signal.reason) return;

        failure ??= { error };
        stop.abort();
      }
      timings[i] = own[0]!;
    };
    ended.push(one());
  }
  await Promise.all(ended);

  const failed = failure as { error: unknown } | null;
  if (failed) throw withStepTimings(failed.error, timings);

  return timings;
}
