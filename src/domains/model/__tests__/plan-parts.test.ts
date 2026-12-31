import { describe, expect, it } from 'vitest';
import { nextPlan, type PlanChange } from '../plan-changes.js';
import { planMark, type Plan, type PlanPart } from '../plan-parts.js';

// What a plan takes from the chat (#1241): 1 started, 2 to 4 didn't, and 4 needs 3.
const part = (position: number, over: Partial<PlanPart> = {}): PlanPart => ({
  id: String(position),
  position,
  title: `La ${position}`,
  body: 'Su detalle',
  dependsOn: [],
  covers: [],
  started: false,
  ...over,
});
const plan = { workId: '1', target: 12, closed: null, parts: [part(1, { started: true }), part(2), part(3), part(4, { dependsOn: [3] })] };
const add = { kind: 'add' as const, title: 'Nueva', body: 'Su detalle', dependsOn: [] as number[] };

const refused = (on: Pick<Plan, 'parts' | 'closed'>, ...changes: PlanChange[]) => {
  const next = nextPlan(on, changes);

  return 'why' in next ? next.why : null;
};
const left = (...changes: PlanChange[]) => {
  const next = nextPlan(plan, changes);
  if ('why' in next) throw new Error(next.why);

  return next.parts.map((p) => [p.position, p.title, p.dependsOn]);
};

describe("a change in a plan's parts", () => {
  it.each([
    ['the title of one that didn’t start', { kind: 'edit', part: 2, title: 'Otra' }],
    ['the requirements one covers', { kind: 'edit', part: 2, covers: ['R1'] }],
    ['what one needs', { kind: 'edit', part: 4, dependsOn: [1, 2] }],
    ['a new one in the middle', { ...add, at: 2, dependsOn: [1] }],
    ['a new one at the end', { ...add, dependsOn: [4] }],
    ['one less, in the middle', { kind: 'remove', part: 2 }],
  ] as Array<[string, PlanChange]>)('takes %s', (_what, change) => {
    expect(refused(plan, change)).toBeNull();
  });

  it.each([
    ['one that started', { kind: 'edit', part: 1, title: 'Otra' }, 'La parte 1 ya empezó'],
    ['removing one that started', { kind: 'remove', part: 1 }, 'La parte 1 ya empezó'],
    ['one that isn’t there', { kind: 'remove', part: 9 }, 'no tiene una parte 9'],
    ['a new one before one that started', { ...add, at: 1 }, 'desde la 2'],
    ['a new one past the end', { ...add, at: 6 }, 'de la 1 a la 5'],
    ['one that needs a later one', { kind: 'edit', part: 2, dependsOn: [3] }, 'solo de las anteriores'],
    ['a new one that needs itself', { ...add, at: 3, dependsOn: [3] }, 'solo de las anteriores'],
    ['removing one another needs, naming it', { kind: 'remove', part: 3 }, 'depende la parte 4'],
    ['what is already so', { kind: 'edit', part: 2, title: 'La 2' }, 'ya está así'],
  ] as Array<[string, PlanChange, string]>)('refuses %s', (_what, change, why) => {
    expect(refused(plan, change)).toContain(why);
  });

  it('refuses to renumber one that started after it, since its branch goes by its number', () => {
    const later = { ...plan, parts: [part(1), part(2, { started: true })] };

    expect(refused(later, { kind: 'remove', part: 1 })).toContain('La parte 2 ya empezó');
  });

  it('refuses to leave the plan without parts, and any change once the work ended', () => {
    expect(refused({ closed: null, parts: [part(1)] }, { kind: 'remove', part: 1 })).toContain('única parte');
    expect(refused({ ...plan, closed: 'Ya terminó.' }, add)).toBe('Ya terminó.');
  });

  it('is asked on the plan as it was: another title or order is another plan, one that started isn’t', () => {
    const [one, two, ...rest] = plan.parts;

    expect(planMark({ ...plan, parts: [one!, { ...two!, title: 'Otra' }, ...rest] })).not.toBe(planMark(plan));
    expect(planMark({ ...plan, parts: [two!, one!, ...rest] })).not.toBe(planMark(plan));
    expect(planMark({ ...plan, parts: [one!, { ...two!, started: true }, ...rest] })).toBe(planMark(plan));
  });

  it('takes several by the numbers that were read, in any order (#1652)', () => {
    // Arrange
    const changes: PlanChange[] = [
      { kind: 'remove', part: 3 },
      { ...add, at: 2, ref: 'nueva', dependsOn: [1] },
      { kind: 'edit', part: 4, dependsOn: [2, 'nueva'] },
    ];

    // Act
    const asked = left(...changes);
    const reversed = left(...[...changes].reverse());

    // Assert
    expect(asked).toEqual([
      [1, 'La 1', []],
      [2, 'Nueva', [1]],
      [3, 'La 2', []],
      [4, 'La 4', [2, 3]],
    ]);
    expect(reversed).toEqual(asked);
  });

  it('puts the new ones that go before the same part in the order they were asked (#1652)', () => {
    expect(left({ ...add, at: 3, title: 'A' }, { ...add, at: 3, title: 'B' }).map((p) => p[1])).toEqual(['La 1', 'La 2', 'A', 'B', 'La 3', 'La 4']);
  });

  it.each([
    [
      'all that is wrong, with its number',
      [{ kind: 'edit', part: 1, title: 'Otra' }, add, { kind: 'remove', part: 9 }],
      /Cambio 1: .*ya empezó.* Cambio 3: .*parte 9/,
    ],
    [
      'the same part twice',
      [
        { kind: 'edit', part: 2, title: 'Otra' },
        { kind: 'remove', part: 2 },
      ],
      /Cambio 2: La parte 2 ya va en otro cambio/,
    ],
    [
      'two new ones with the same ref',
      [
        { ...add, ref: 'a' },
        { ...add, ref: 'a' },
      ],
      /Cambio 2: Ya hay otra parte nueva/,
    ],
    [
      'one that needs a part removed',
      [
        { kind: 'remove', part: 2 },
        { ...add, dependsOn: [2] },
      ],
      /Cambio 2: La parte 2 se quita/,
    ],
    [
      'one that needs a new part after it',
      [
        { ...add, ref: 'fin' },
        { kind: 'edit', part: 2, dependsOn: ['fin'] },
      ],
      /Cambio 2: .*solo de las anteriores/,
    ],
    ['one that needs a new part nobody adds', [add, { kind: 'edit', part: 2, dependsOn: ['otra'] }], /Cambio 2: .*ref «otra»/],
    ['leaving no parts', [2, 3, 4].map((n) => ({ kind: 'remove', part: n })), /^No se hizo ningún cambio\. El plan quedaría sin partes/],
    ['more parts than a plan takes', Array(27).fill(add), /quedaría con 31 partes/],
  ] as Array<[string, PlanChange[], RegExp]>)('refuses them all for %s (#1652)', (what, changes, why) => {
    const on = what === 'leaving no parts' ? { ...plan, parts: [part(2), part(3), part(4)] } : plan;

    expect(refused(on, ...changes)).toMatch(why);
  });
});
