import type { Db } from '@platform/db/db.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { dropTask, lastRuns, tasksOf, type BriefTask, type TaskText } from '@domains/chat/brief/tasks.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { workspaceIdOf, workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { changeTask, makeTask, runNow, theirs } from './change.js';
import { taskView } from './view.js';

// The person's own tasks, from the chat (#961): made, changed, done now or
// taken out at once, with a card that leads to the task.

export const TASKS = 'task-change';

export const isTaskChange = (row: Pick<ChatAction, 'action'>) => row.action === TASKS;

interface Asked extends Partial<TaskText> {
  id?: string;
  run?: boolean;
  remove?: boolean;
}

// tone: keep, answers to the agent.
const NOT_THEIRS = 'quien te escribió no puede programar tareas aquí: hace falta poder actuar en un repositorio del workspace';
const MISSING = 'para una tarea nueva faltan `title`, `ask`, `days` y `at`; para cambiar una que existe, su `id`';
const NOTHING = 'di qué se cambia de esa tarea, o `run` o `remove`';

const DAYS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

export const daysText = (days: number[]) =>
  days.length === 7
    ? 'Todos los días'
    : days.join() === '1,2,3,4,5'
      ? 'De lunes a viernes'
      : `Cada ${days
          .map((d) => DAYS[d])
          .join(', ')
          .replace(/, ([^,]+)$/, ' y $1')}`;

const TELL_TEXT = { found: 'Avisa si encuentra algo', always: 'Avisa siempre', never: 'Sin avisos' };

function cardOf(title: string, task: BriefTask): ChatActionCard {
  const value = [
    `**${task.title}**`,
    `- ${daysText(task.days)}, a las ${task.at}`,
    `- ${task.repo ?? 'Todo el workspace'}`,
    `- ${task.proposes ? 'Informa y propone issues' : 'Solo informa'}`,
    `- ${TELL_TEXT[task.tell]}${task.mail && task.tell !== 'never' ? ', también por correo' : ''}`,
    ...(task.enabled ? [] : ['- En pausa']),
  ].join('\n');

  return { title, button: 'Guardar', text: { label: '', value }, notes: [] };
}

async function listed(db: Db, workspace: string, login: string) {
  const tasks = await tasksOf(db, workspace, login);
  const last = await lastRuns(
    db,
    tasks.map((task) => task.id),
  );

  return tasks.map((task) => taskView(task, last.get(task.id)));
}

export async function runTaskChange(
  db: Db,
  row: ChatAction,
  person: Person,
): Promise<{ card?: ChatActionCard; result: Record<string, unknown> } | { why: string }> {
  if (!isWorkspaceItem(row.item)) return { why: NOT_THEIRS };
  const workspace = workspaceIdOf(row.item);
  const { login } = person.session;
  const repos = (await workspaceRepos(db, workspace, person.access)).map((e) => e.productRepo).filter((repo) => can(person.access, repo, 'acciones'));
  if (!repos.length) return { why: NOT_THEIRS };

  const { id, run, remove, ...patch } = row.input as Asked;
  if (!id && !Object.keys(patch).length) return run || remove ? { why: MISSING } : { result: { tasks: await listed(db, workspace, login) } };

  if (!id) {
    const { title, ask, days, at, repo = null, proposes = true, tell = 'found', mail = false, enabled = true } = patch;
    if (!title || !ask || !days || !at) return { why: MISSING };
    const done = await makeTask(db, workspace, login, repos, { title, ask, days, at, repo, proposes, tell, mail, enabled });
    if ('error' in done) return { why: done.error };
    if (run) await runNow(db, done.task);

    return { card: cardOf('Programar una tarea', done.task), result: { task: done.task.id, next: taskView(done.task, undefined).next, running: Boolean(run) } };
  }

  const had = await theirs(db, workspace, login, id);
  if (!had) return { why: `no hay una tarea suya con el id ${id}: pídelas sin nada para ver las que tiene` };
  if (remove) {
    await dropTask(db, id);

    return { card: cardOf('Eliminar una tarea programada', had), result: { removed: id } };
  }
  const changes = Object.keys(patch).length > 0;
  if (!changes && !run) return { why: NOTHING };
  const done = changes ? await changeTask(db, had, repos, patch) : { task: had };
  if ('error' in done) return { why: done.error };
  // tone: keep, an answer to the agent.
  if (run && !(await runNow(db, done.task)) && !changes) return { why: 'ya está en curso: la respuesta llega sola a la conversación de su resumen' };

  return {
    card: cardOf(changes ? 'Cambiar una tarea programada' : 'Ejecutar una tarea programada', done.task),
    result: { task: id, next: taskView(done.task, undefined).next, ...(run ? { running: true } : {}) },
  };
}
