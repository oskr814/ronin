import { getDb, type Db } from '../db/db.js';
import { log, redact } from '../logger.js';
import type { RunLine } from '../agents/run-record.js';
import type { ActionTrace } from './trace.js';

// What the agents did outside their folder, in the database (agent_actions):
// a run's file goes after two weeks, and this stays. Only what changes
// something, or was refused; what only read is in the run's file.

export interface ActionBy {
  repo: string;
  // Who served it: a run, the companion of a pull request, or the chat, for
  // what it does itself (the rest of the chat's is in chat_actions).
  source: 'run' | 'companion' | 'chat';
  runId?: string;
  conversation?: string;
  issueNumber?: number;
  prNumber?: number;
  workId?: string;
  // The person who asked for it; none, ronin on its own.
  askedBy?: string | null;
}

export async function noteAction(db: Db, by: ActionBy, trace: ActionTrace, at = new Date()): Promise<void> {
  const clean = (text: string | undefined) => (text === undefined ? null : redact(text));
  await db
    .insertInto('agent_actions')
    .values({
      at: at.toISOString(),
      repo: by.repo,
      source: by.source,
      run_id: by.runId ?? null,
      conversation_id: by.conversation ?? null,
      issue_number: by.issueNumber ?? null,
      pr_number: by.prNumber ?? null,
      work_id: by.workId ?? null,
      asked_by: by.askedBy ?? null,
      name: trace.name,
      outcome: trace.outcome,
      error: clean(trace.error?.slice(0, 2000)),
      about: clean(trace.about),
      url: clean(trace.url),
    })
    .execute();
}

// For who serves it: what can't be kept is logged, and never fails what was done.
export async function keepAction(by: ActionBy, trace: ActionTrace, db?: Db): Promise<void> {
  if (trace.reads) return;

  const at = new Date();
  try {
    await noteAction(db ?? getDb(), by, trace, at);
  } catch (error) {
    log.error(`no se pudo guardar la acción ${trace.name}`, error);
  }
}

// A run's, as its file has them (run-record.ts).
export async function actionsOfRun(db: Db, runId: string): Promise<RunLine[]> {
  const rows = await db.selectFrom('agent_actions').selectAll().where('run_id', '=', runId).orderBy('at').execute();

  return rows.map(({ at, name, outcome, error, about, url }) => ({
    type: 'action',
    ts: at.toISOString(),
    name,
    outcome,
    ...(error ? { error } : {}),
    ...(about ? { about } : {}),
    ...(url ? { url } : {}),
  }));
}
