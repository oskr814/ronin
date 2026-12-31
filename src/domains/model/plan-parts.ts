import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { liveSlices } from '@platform/agents/runs-store.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { isClosedWork } from '@domains/model/work/states.js';
import { settleProgress } from '@domains/model/work/work.js';
import { nextPlan, samePart, type NextPlan, type PlanChange } from './plan-changes.js';
import type { WorkRef, WorkTarget } from './types.js';
import { createTask, lookupWork, userOf } from './writes-rows.js';
import type { ModelWrites } from './writes.js';

// The parts of a plan already made, changed from the chat (#1241), several at
// a time (#1652, plan-changes.ts). Only a part that didn't start changes, and
// none that did moves: a part's branch goes by its number (stack.ts), so a
// started one keeps its own.

export interface PlanPart {
  id: string;
  // From 1, as people name it.
  position: number;
  title: string;
  // Null in a plan that left only titles.
  body: string | null;
  // The parts it needs, by their number.
  dependsOn: number[];
  // The spec's requirements it covers (#1355).
  covers: string[];
  // It ended, has a pull request, or ronin is on it.
  started: boolean;
}

export interface Plan {
  workId: string;
  target: WorkTarget;
  parts: PlanPart[];
  // Why none of it changes now: the work ended, or its plan is still being made.
  closed: string | null;
}

// A part about to start has no run yet while its checkout is made: how long it counts as started.
const STARTING_MS = 30 * 60_000;

// The plan as a card was asked on: with another one, the card's part may not be the same.
export function planMark(plan: Plan): string {
  const said = [plan.workId, ...plan.parts.map((p) => [p.id, p.title, p.body, p.dependsOn, p.covers])];

  return createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 40);
}

// A work's plan; null for one that goes by none (a direct issue).
export async function planOf(db: Querier, workId: string): Promise<Plan | null> {
  const work = await db
    .selectFrom('works')
    .innerJoin('external_refs as ref', (join) => join.onRef('ref.entity_id', '=', 'works.id').on('ref.entity_type', '=', 'work').on('ref.kind', '=', 'work'))
    .select(['works.state', 'works.options', 'ref.connection_id', 'ref.external_id'])
    .where('works.id', '=', workId)
    .executeTakeFirst();
  const options = (work?.options ?? {}) as { planned?: boolean; planPending?: string; partStarting?: { position: number; at: string } };
  if (!work || !options.planned) return null;

  const [tasks, live] = await Promise.all([
    db
      .selectFrom('tasks')
      .leftJoin('staged_changes as staged', 'staged.task_id', 'tasks.id')
      .select([
        'tasks.id',
        'tasks.position',
        'tasks.title',
        'tasks.body',
        'tasks.depends_on',
        'tasks.covers',
        'tasks.state',
        'tasks.change_id',
        'staged.task_id as staged',
      ])
      .where('tasks.work_id', '=', workId)
      .orderBy('tasks.position')
      .execute(),
    liveSlices(db, workId),
  ]);
  if (!tasks.length && !options.planPending) return null;
  const { partStarting } = options;
  const starting = partStarting && Date.now() - Date.parse(partStarting.at) < STARTING_MS ? partStarting.position : null;

  return {
    workId,
    target: { connectionId: work.connection_id, kind: 'work', id: work.external_id },
    parts: tasks.map((t) => ({
      id: String(t.id),
      position: t.position,
      title: t.title,
      body: t.body,
      dependsOn: t.depends_on,
      covers: t.covers,
      started: t.state !== 'pending' || t.change_id !== null || t.staged !== null || live.has(t.position - 1) || starting === t.position,
    })),
    closed: isClosedWork(work.state)
      ? 'El trabajo ya terminó: un ajuste va en un issue nuevo.'
      : options.planPending
        ? 'ronin todavía arma el plan: sus partes se cambian cuando termine.'
        : null,
  };
}

// Changes it, if it's still the plan the person saw: all the changes, or none
// (one transaction). Refused, it says why.
export async function changePlan(model: ModelWrites, plan: Plan, changes: PlanChange[], by: string): Promise<void> {
  const mark = planMark(plan);

  await model.on(plan.target, 'el cambio en las partes', async (trx, work) => {
    // One at a time, and never while the tick starts a part (startPart).
    await trx.selectFrom('works').select('id').where('id', '=', work.id).forUpdate().execute();
    const now = await planOf(trx, work.id);
    if (!now || planMark(now) !== mark) throw new DomainError('El plan cambió desde que se propuso: no se hizo nada.', { status: 409 });
    const next = nextPlan(now, changes);
    if ('why' in next) throw new DomainError(next.why, { status: 409 });

    const ctx: EventContext = { source: 'dashboard', onBehalfOf: await userOf(trx, by) };
    await apply(trx, ctx, work, next);
    await settleProgress(trx, ctx, work.id);
  });
}

async function apply(trx: Querier, ctx: EventContext, work: WorkRef, next: NextPlan): Promise<void> {
  for (const gone of next.removed) {
    await trx.deleteFrom('tasks').where('id', '=', gone.id).execute();
    await recordEvent(trx, ctx, { entity: { type: 'task', id: gone.id }, kind: 'task.removed', payload: { work: work.id, position: gone.position } });
  }

  // Two never have the same number: those that go up, the last one first; then those that go down, or stay.
  const kept = next.parts.flatMap((part) => (part.was && !samePart(part, part.was) ? [{ part, was: part.was }] : []));
  const up = kept.filter(({ part, was }) => part.position > was.position).reverse();
  const rest = kept.filter(({ part, was }) => part.position <= was.position);
  for (const { part, was } of [...up, ...rest]) await update(trx, ctx, work, was, part);

  for (const part of next.parts.filter((p) => !p.was))
    await createTask(trx, ctx, work, part.position, part.title, { body: part.body, dependsOn: part.dependsOn, covers: part.covers });
}

async function update(
  trx: Querier,
  ctx: EventContext,
  work: WorkRef,
  part: PlanPart,
  next: Pick<PlanPart, 'position' | 'title' | 'body' | 'dependsOn' | 'covers'>,
): Promise<void> {
  await trx
    .updateTable('tasks')
    .set({
      position: next.position,
      title: next.title,
      body: next.body,
      depends_on: JSON.stringify(next.dependsOn),
      covers: JSON.stringify(next.covers),
      updated_at: new Date().toISOString(),
    })
    .where('id', '=', part.id)
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'task', id: part.id }, kind: 'task.updated', payload: { work: work.id, position: next.position } });
}

// The tick is about to start a part, before its run is there to see: from
// here it doesn't change. False when the plan changed since it was read, and
// that number is another part's.
export async function startPart(db: Db, repo: string, target: WorkTarget, index: number, title: string): Promise<boolean> {
  const work = await lookupWork(db, repo, target);
  if (!work) return true;

  return db.transaction().execute(async (trx) => {
    await trx.selectFrom('works').select('id').where('id', '=', work.id).forUpdate().execute();
    const task = await trx
      .selectFrom('tasks')
      .select('title')
      .where('work_id', '=', work.id)
      .where('position', '=', index + 1)
      .executeTakeFirst();
    if (task?.title !== title) return false;

    await setStarting(trx, work.id, { position: index + 1, at: new Date().toISOString() });

    return true;
  });
}

// Its run ended, or never came to be: what it left says whether it started.
export async function partStopped(db: Db, repo: string, target: WorkTarget): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (work) await setStarting(db, work.id, null);
}

async function setStarting(db: Querier, workId: string, starting: { position: number; at: string } | null): Promise<void> {
  const options = starting ? sql<string>`options || ${JSON.stringify({ partStarting: starting })}::jsonb` : sql<string>`options - 'partStarting'`;
  await db.updateTable('works').set({ options }).where('id', '=', workId).execute();
}
