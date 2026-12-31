import type { Plan, PlanPart } from './plan-parts.js';

// Several changes in a plan's parts, asked together (#1652): how the plan is
// left, or why it isn't. Every number is the plan's as it was read, also after
// a change that moves the rest, so their order doesn't matter; a new part has
// none yet, and another change names it by its `ref`.

export type PartRef = number | string;

export type PlanChange =
  | { kind: 'edit'; part: number; title?: string; body?: string; dependsOn?: PartRef[]; covers?: string[] }
  // `at`: the part it goes before; after the last one without it. `dependsOn`: always parts before it.
  | { kind: 'add'; ref?: string; at?: number; title: string; body: string; dependsOn: PartRef[]; covers?: string[] }
  | { kind: 'remove'; part: number };

type AddedPart = Extract<PlanChange, { kind: 'add' }>;

// A part as the changes leave it, with its number then.
export interface NextPart {
  // Null in a new one.
  was: PlanPart | null;
  position: number;
  title: string;
  body: string | null;
  dependsOn: number[];
  covers: string[];
  // Whether a change names it: the rest only moved.
  changed: boolean;
}

export interface NextPlan {
  // In their order.
  parts: NextPart[];
  removed: PlanPart[];
}

// As many as a plan may leave (tasks.set).
export const MAX_PARTS = 30;

const STARTED = 'ya empezó: no se cambia. El ajuste va en una parte nueva.';

const listed = (numbers: number[]) => (numbers.length === 1 ? `la parte ${numbers[0]}` : `las partes ${numbers.join(', ')}`);

const sameList = <T>(a: T[], b: T[]) => a.length === b.length && a.every((n, i) => n === b[i]);

const inOrder = (numbers: number[]) => [...new Set(numbers)].sort((a, b) => a - b);

export const samePart = (a: Omit<NextPart, 'was' | 'changed'>, b: Omit<NextPart, 'was' | 'changed'>) =>
  a.position === b.position && a.title === b.title && a.body === b.body && sameList(a.dependsOn, b.dependsOn) && sameList(a.covers, b.covers);

// What's wrong with one of them, whatever the others do.
function refusedAlone({ parts }: Pick<Plan, 'parts'>, change: PlanChange): string | null {
  if (change.kind === 'add')
    return change.at !== undefined && (change.at < 1 || change.at > parts.length + 1)
      ? `El plan tiene ${parts.length} partes: la nueva va de la 1 a la ${parts.length + 1}.`
      : null;

  const part = parts.find((p) => p.position === change.part);
  if (!part) return `El plan no tiene una parte ${change.part}: tiene ${parts.length}.`;
  if (part.started) return `La parte ${part.position} ${STARTED}`;
  if (change.kind === 'remove') return null;

  if (change.dependsOn && part.body === null && change.body === undefined)
    return `La parte ${part.position} no tiene detalle: para decir de qué depende, hace falta también su detalle.`;
  const next = { ...part, title: change.title ?? part.title, body: change.body ?? part.body, covers: change.covers ?? part.covers };
  const needs = change.dependsOn ?? part.dependsOn;

  return samePart(next, part) && sameList([...new Set(needs)].sort(), [...part.dependsOn].sort()) ? 'La parte ya está así.' : null;
}

// Two that say something of the same part, or name two new ones alike.
function refusedTwice(changes: PlanChange[], i: number): string | null {
  const change = changes[i]!;
  const before = changes.slice(0, i);
  if (change.kind === 'add')
    return change.ref !== undefined && before.some((c) => c.kind === 'add' && c.ref === change.ref)
      ? `Ya hay otra parte nueva con el ref «${change.ref}».`
      : null;

  return before.some((c) => c.kind !== 'add' && c.part === change.part) ? `La parte ${change.part} ya va en otro cambio: va en uno solo.` : null;
}

// All that's wrong, so it's fixed in one go. With one change, just why.
function refusal(whys: Array<{ n: number; why: string }>, many: boolean): { why: string } {
  if (!many) return { why: whys[0]!.why };

  return { why: ['No se hizo ningún cambio.', ...whys.map(({ n, why }) => `Cambio ${n}: ${why}`)].join(' ') };
}

// The parts in the order they're left: a new one goes before the part it names.
function ordered(parts: PlanPart[], changes: PlanChange[]): Array<PlanPart | AddedPart> {
  const gone = new Set(changes.flatMap((c) => (c.kind === 'remove' ? [c.part] : [])));
  const added = changes.filter((c) => c.kind === 'add');
  const last = parts.length + 1;
  const newAt = (at: number) => added.filter((c) => (c.at ?? last) === at);

  return [...parts.flatMap((p) => [...newAt(p.position), ...(gone.has(p.position) ? [] : [p])]), ...newAt(last)];
}

export function nextPlan(plan: Pick<Plan, 'parts' | 'closed'>, changes: PlanChange[]): NextPlan | { why: string } {
  if (plan.closed) return { why: plan.closed };
  const many = changes.length > 1;
  const alone = changes.flatMap((change, i) => {
    const why = refusedAlone(plan, change) ?? refusedTwice(changes, i);

    return why ? [{ n: i + 1, why }] : [];
  });
  if (alone.length) return refusal(alone, many);

  const { parts } = plan;
  const order = ordered(parts, changes);
  const whole = (why: string) => ({ why: many ? `No se hizo ningún cambio. ${why}` : why });
  if (!order.length)
    return whole(
      parts.length === 1
        ? 'Es la única parte del plan: para no hacerla, se descarta el trabajo.'
        : 'El plan quedaría sin partes: para no hacerlas, se descarta el trabajo.',
    );
  if (order.length > MAX_PARTS) return whole(`El plan quedaría con ${order.length} partes: el máximo es ${MAX_PARTS}.`);

  const place = new Map<PlanPart | AddedPart, number>(order.map((p, i) => [p, i + 1]));
  const moved = parts.filter((p) => p.started && place.get(p) !== p.position).at(-1);
  if (moved)
    return whole(
      `La parte ${moved.position} ya empezó y no cambia de número: antes de ella no se agrega ni se quita. Una parte nueva va después, desde la ${moved.position + 1}.`,
    );

  // Where the part a number or a `ref` names is left.
  const refs = new Map(changes.flatMap((c) => (c.kind === 'add' && c.ref !== undefined ? [[c.ref, c] as const] : [])));
  const placeOf = (ref: PartRef) => {
    const named = typeof ref === 'number' ? parts.find((p) => p.position === ref) : refs.get(ref);

    return named && place.get(named);
  };
  const removed = parts.filter((p) => !place.has(p));
  const badNeeds = (needs: PartRef[], position: number): string | null => {
    const unknown = needs.find((n) => typeof n === 'string' && !refs.has(n));
    if (unknown !== undefined) return `Ninguna parte nueva tiene el ref «${unknown}».`;
    const gone = needs.find((n) => removed.some((p) => p.position === n));
    if (gone !== undefined) return `La parte ${gone} se quita: no se puede depender de ella.`;

    return needs.some((n) => (placeOf(n) ?? Infinity) >= position) ? 'Una parte depende solo de las anteriores.' : null;
  };
  const edits = new Map(changes.flatMap((c) => (c.kind === 'edit' ? [[c.part, c] as const] : [])));

  const wrong = changes.flatMap((change, i) => {
    if (change.kind === 'remove') {
      // One whose needs change too says so in its own change.
      const needing = parts.filter((p) => place.has(p) && !edits.get(p.position)?.dependsOn && p.dependsOn.includes(change.part)).map((p) => p.position);

      return needing.length
        ? [
            {
              n: i + 1,
              why: `De la parte ${change.part} ${needing.length === 1 ? 'depende' : 'dependen'} ${listed(needing)}: hay que cambiar también de qué depende${needing.length === 1 ? '' : 'n'}.`,
            },
          ]
        : [];
    }
    const at = place.get(change.kind === 'add' ? change : parts.find((p) => p.position === change.part)!)!;
    const why = change.dependsOn ? badNeeds(change.dependsOn, at) : null;

    return why ? [{ n: i + 1, why }] : [];
  });
  if (wrong.length) return refusal(wrong, many);

  const numbers = (needs: PartRef[]) => inOrder(needs.map((n) => placeOf(n)!));
  const next = order.map((p, i): NextPart => {
    const position = i + 1;
    if ('kind' in p) return { was: null, position, title: p.title, body: p.body, dependsOn: numbers(p.dependsOn), covers: p.covers ?? [], changed: true };
    const edit = edits.get(p.position);

    return {
      was: p,
      position,
      title: edit?.title ?? p.title,
      body: edit?.body ?? p.body,
      dependsOn: numbers(edit?.dependsOn ?? p.dependsOn),
      covers: edit?.covers ?? p.covers,
      changed: edit !== undefined,
    };
  });

  return { parts: next, removed };
}
