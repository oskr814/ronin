import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { nextDue, runsOf, type BriefTask, type RunStatus, type TaskRun, type TaskText } from '@domains/chat/brief/tasks.js';

// A person's tasks (#961) as Seguimiento shows them.

export interface RunView {
  id: string;
  status: RunStatus;
  summary: string | null;
  at: string;
  // How long it took, in ms, when it ended.
  took: number | null;
}

export interface TaskView extends TaskText {
  id: string;
  // The day of the next one (YYYY-MM-DD); null in pause.
  next: string | null;
  last: RunView | null;
}

export interface TaskPageView extends TaskView {
  runs: RunView[];
  // Where it's answered.
  conversation: string | null;
}

export interface TasksView {
  tasks: TaskView[];
  // Where one can look.
  repos: string[];
  mailTo: string | null;
}

export const runView = ({ id, status, summary, createdAt, startedAt, endedAt }: TaskRun): RunView => ({
  id,
  status,
  summary,
  at: createdAt,
  took: startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : null,
});

export function taskView(task: BriefTask, last: TaskRun | undefined, now = new Date()): TaskView {
  const { id, title, ask, days, at, repo, proposes, tell, mail, enabled } = task;

  return {
    ...{ id, title, ask, days, at, repo, proposes, tell, mail, enabled },
    next: nextDue(task, now, config.timezone),
    last: last ? runView(last) : null,
  };
}

export async function taskPage(db: Db, task: BriefTask, conversation: string | null): Promise<TaskPageView> {
  const runs = await runsOf(db, task.id);

  return { ...taskView(task, runs[0]), runs: runs.map(runView), conversation };
}
