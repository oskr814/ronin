import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { daysText, runLook, runText, useTasks, type TaskView } from '@apps/dashboard/src/lib/tasks.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { ago, useNow } from '@ui/time.js';

function TaskRow({ task, now }: { task: TaskView; now: number }) {
  const shell = useShell();

  return (
    <button type="button" className="tk-row" onClick={() => shell.openFollowing(task.id)}>
      <span className="t">
        <b>{task.title}</b>
        <small>
          {daysText(task.days)}, {task.at}
        </small>
      </span>
      {!task.enabled && <span className="chip idle">En pausa</span>}
      <span className="l">
        {task.last ? (
          <>
            <Dot cls={runLook(task.last).dot} />
            <span>{runText(task.last)}</span>
            <small>{ago(task.last.at, now)}</small>
          </>
        ) : (
          <small>Todavía no corrió</small>
        )}
      </span>
    </button>
  );
}

// What they ask for at its hour (#961).
export function Tasks() {
  const shell = useShell();
  const now = useNow();
  const { data, error } = useTasks();

  return (
    <div className="tk-sec">
      <Sec title="Tareas programadas" lead="Solo para ti. Un pedido concreto, a su hora: el resultado llega al mismo chat.">
        {error ? (
          <p className="fw-none">{error.message}</p>
        ) : !data ? (
          <p className="fw-none">Cargando…</p>
        ) : data.tasks.length ? (
          data.tasks.map((task) => <TaskRow key={task.id} task={task} now={now} />)
        ) : (
          <p className="fw-none">Ninguna todavía. También se crean desde el chat: «todos los lunes a las 9 revisa…».</p>
        )}
      </Sec>
      <button type="button" className="btn-s" onClick={() => shell.openFollowing('nueva')}>
        Nueva tarea
      </button>
    </div>
  );
}
