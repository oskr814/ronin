import { DATA_STEP } from './seed-steps.js';
import type { AppDefinition, AppStep } from './types.js';

// What each step of an app waits for (#1566). Without `after`, every step
// before it in the list, as they always ran. With it, only the ones it names,
// so what doesn't depend on each other runs at the same time. A step only
// waits for earlier ones: the list still reads in order, and has no cycles.

const COMPOSE = 'compose';
const nameOf = (step: AppStep): string | undefined => ('compose' in step ? (step.services ? DATA_STEP : COMPOSE) : step.name);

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

const templatesOf = (step: AppStep): string[] =>
  'run' in step ? [step.run, ...Object.values(step.env ?? {})] : 'start' in step ? [step.start, ...Object.values(step.env ?? {})] : [];
const mentions = (step: AppStep, key: RegExp) => templatesOf(step).some((text) => key.test(text));

// Fails when the order leaves a step running before the stack it uses is up,
// or while the snapshot stops the services it uses to copy their data.
export function checkOrder(steps: AppStep[], snapshot: AppDefinition['snapshot'], where: string): void {
  if (!runsTogether(steps)) return;

  const label = (i: number) => `"${nameOf(steps[i]!) ?? `steps[${i}]`}"`;
  const waits = steps.map((_, i) => {
    try {
      return waitsFor(steps.slice(0, i + 1))[i]!;
    } catch (error) {
      throw new Error(`${where}.steps[${i}].${(error as Error).message}`);
    }
  });
  const ancestors: Array<Set<number>> = [];
  for (const [i, direct] of waits.entries()) ancestors[i] = new Set(direct.flatMap((j) => [j, ...ancestors[j]!]));

  // The data services are enough for what runs in them, the seed.
  const compose = steps.findIndex((step) => 'compose' in step);
  for (const [i, step] of steps.entries())
    if (compose >= 0 && compose < i && mentions(step, /\{\{\s*compose\s*\}\}/) && !ancestors[i]!.has(compose))
      throw new Error(`${where}.steps[${i}]: el paso ${label(i)} usa {{compose}} y puede correr antes de que levante: agrega "${COMPOSE}" a su after`);

  if (!snapshot) return;

  const saved = steps.findIndex((step) => nameOf(step) === snapshot.after);
  if (!ancestors[saved]!.has(compose)) throw new Error(`${where}.snapshot.after: el paso ${label(saved)} tiene que esperar a "${COMPOSE}"`);

  const services = snapshot.services.map((name) => name.replace(/[.]/g, '\\.')).join('|');
  const stack = new RegExp(`\\{\\{\\s*(compose|((public|local)\\.)?ports\\.(${services})\\.\\d+)\\s*\\}\\}`);
  for (const [i, step] of steps.entries())
    if (i !== saved && mentions(step, stack) && !ancestors[i]!.has(saved) && !ancestors[saved]!.has(i))
      throw new Error(
        `${where}.steps[${i}]: el paso ${label(i)} usa el stack y puede correr mientras se copian los datos: ponlo antes o después de ${label(saved)} con after`,
      );
}
