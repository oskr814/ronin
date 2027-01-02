import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import type { RunView, TaskPageView, TasksView, TaskView } from '@apps/api/dashboard/brief/tasks/view.js';

// The person's tasks at their hour (#961), as Seguimiento reads and changes them.

export type { RunView, TaskPageView, TasksView, TaskView };
export type TaskInput = Pick<TaskView, 'title' | 'ask' | 'days' | 'at' | 'repo' | 'proposes' | 'tell' | 'mail' | 'enabled'>;

const TASKS_KEY = ['brief', 'tasks'];
const taskKey = (id: string) => [...TASKS_KEY, id];
const api = () => client.api.brief.tasks;
const going = (run: RunView | null | undefined) => run?.status === 'queued' || run?.status === 'running';

export function useTasks(on = true) {
  return useQuery({
    queryKey: TASKS_KEY,
    queryFn: () => ok(api().$get()) as Promise<TasksView>,
    enabled: on,
    refetchInterval: ({ state }) => (state.data?.tasks.some((task) => going(task.last)) ? 5_000 : 60_000),
  });
}

export function useTask(id: string) {
  return useQuery({
    queryKey: taskKey(id),
    queryFn: () => ok(api()[':id'].$get({ param: { id } })) as Promise<TaskPageView>,
    refetchInterval: ({ state }) => (going(state.data?.runs[0]) ? 5_000 : 60_000),
  });
}

function keep(task: TaskPageView): TaskPageView {
  queryClient.setQueryData(taskKey(task.id), task);
  void queryClient.invalidateQueries({ queryKey: TASKS_KEY, exact: true });

  return task;
}

export const makeTask = async (json: TaskInput) => keep((await ok(api().$post({ json }))) as TaskPageView);

export const changeTask = async (id: string, json: Partial<TaskInput>) => keep((await ok(api()[':id'].$patch({ param: { id }, json }))) as TaskPageView);

export const runTask = async (id: string) => keep((await ok(api()[':id'].run.$post({ param: { id } }))) as TaskPageView);

export async function dropTask(id: string): Promise<void> {
  await ok(api()[':id'].$delete({ param: { id } }));
  queryClient.removeQueries({ queryKey: taskKey(id) });
  await queryClient.invalidateQueries({ queryKey: TASKS_KEY, exact: true });
}

const DAYS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
export const WEEK = [1, 2, 3, 4, 5];

export const daysText = (days: number[]) =>
  days.length === 7
    ? 'Todos los días'
    : days.join() === WEEK.join()
      ? 'De lunes a viernes'
      : `Cada ${days
          .map((d) => DAYS[d])
          .join(', ')
          .replace(/, ([^,]+)$/, ' y $1')}`;

export const nextText = (day: string, at: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}, ${at}`;

const RUN = {
  queued: ['idle', 'En cola'],
  running: ['live', 'En curso'],
  found: ['warn', 'Encontró algo'],
  none: ['idle', 'Sin novedades'],
  failed: ['crit', 'Falló'],
  stopped: ['idle', 'Se detuvo'],
} as const;

export const runLook = (run: RunView) => ({ dot: RUN[run.status][0], label: RUN[run.status][1] });

// What it left, or where it is.
export const runText = (run: RunView) => run.summary ?? RUN[run.status][1];
