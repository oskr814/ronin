import type { AppStep } from './types.js';

// What each step of an app waits for (#1566). Without `after`, every step
// before it in the list, as they always ran. With it, only the ones it names,
// so what doesn't depend on each other runs at the same time. A step only
// waits for earlier ones: the list still reads in order, and has no cycles.

const nameOf = (step: AppStep): string | undefined => ('compose' in step ? 'compose' : step.name);

export const runsTogether = (steps: AppStep[]): boolean => steps.some((step) => step.after);

// By position: the ones each step waits for.
export function waitsFor(steps: AppStep[]): number[][] {
  return steps.map((step, i) => {
    const before = steps.slice(0, i).map((_, j) => j);
    if (!step.after) return before;

    return step.after.map((name) => {
      const named = before.filter((j) => nameOf(steps[j]!) === name);
      if (named.length !== 1)
        throw new Error(named.length ? `after: hay más de un paso "${name}" antes de este` : `after: no hay un paso con name "${name}" antes de este`);

      return named[0]!;
    });
  });
}
