import { useState } from 'react';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';
import { changeTask, daysText, dropTask, nextText, runTask, useTask, useTasks, type TaskPageView } from '@apps/dashboard/src/lib/tasks.js';
import { Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Form } from './components/Task/Form.js';
import { Runs } from './components/Task/Runs.js';

const TELL = { found: 'Si encuentra algo', always: 'Siempre', never: 'Nunca' };

// A task (#961): what it asks for, and each time it ran.
export function Task({ id }: { id: string }) {
  const shell = useShell();
  const { data, error } = useTasks();
  const made = id !== 'nueva';
  const back = (
    <button type="button" className="tk-back" onClick={() => shell.openFollowing()}>
      Seguimiento
    </button>
  );

  return (
    <div className="today">
      <div className="aj-col fw">
        {back}
        {error ? (
          <div className="empty">{error.message}</div>
        ) : !data ? (
          <div className="empty">Cargando…</div>
        ) : made ? (
          <Made key={id} id={id} repos={data.repos} mailTo={data.mailTo} />
        ) : (
          <>
            <h1>Nueva tarea</h1>
            <Form repos={data.repos} mailTo={data.mailTo} onDone={(saved) => shell.openFollowing(saved ?? undefined)} />
          </>
        )}
      </div>
    </div>
  );
}

function Made({ id, repos, mailTo }: { id: string; repos: string[]; mailTo: string | null }) {
  const { data: task, error } = useTask(id);
  const [editing, setEditing] = useState(false);
  if (error) return <div className="empty">{error.message}</div>;
  if (!task) return <div className="empty">Cargando…</div>;

  return editing ? (
    <>
      <h1>Editar la tarea</h1>
      <Form task={task} repos={repos} mailTo={mailTo} onDone={() => setEditing(false)} />
    </>
  ) : (
    <Shown task={task} onEdit={() => setEditing(true)} />
  );
}

function Shown({ task, onEdit }: { task: TaskPageView; onEdit: () => void }) {
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const going = task.runs[0]?.status === 'queued' || task.runs[0]?.status === 'running';
  const act = async (what: () => Promise<unknown>, said?: string) => {
    setBusy(true);
    try {
      await what();
      if (said) shell.toast(said);
    } catch (e) {
      shell.toast(`No se pudo: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const drop = () => {
    if (!confirm(`¿Eliminar «${task.title}»? Se pierde su historial; lo que respondió queda en el chat.`)) return;
    void act(async () => {
      await dropTask(task.id);
      shell.openFollowing();
    }, 'Eliminada.');
  };

  return (
    <>
      <div className="tk-head">
        <h1>{task.title}</h1>
        <p className="lead">
          {!task.enabled && <span className="chip idle">En pausa</span>}
          {daysText(task.days)}, {task.at}
          {task.next && ` · Próxima: ${nextText(task.next, task.at)}`}
        </p>
        <div className="tk-acts">
          <button type="button" className={`btn-s${going ? '' : ' primary'}`} disabled={busy || going} onClick={() => void act(() => runTask(task.id))}>
            Ejecutar ahora
          </button>
          <MoreActions
            start
            items={[
              { id: 'edit', label: 'Editar', onPick: onEdit },
              {
                id: 'pause',
                label: task.enabled ? 'Pausar' : 'Reanudar',
                onPick: () => void act(() => changeTask(task.id, { enabled: !task.enabled }), task.enabled ? 'En pausa.' : 'Reanudada.'),
              },
              { id: 'drop', label: 'Eliminar', danger: true, onPick: drop },
            ]}
          />
        </div>
      </div>
      <dl className="tk-facts">
        <dt>Qué hacer</dt>
        <dd>{task.ask}</dd>
        <dt>Dónde</dt>
        <dd>{task.repo ?? 'Todo el workspace'}</dd>
        <dt>Qué puede hacer</dt>
        <dd>{task.proposes ? 'Informar y proponer issues' : 'Solo informar'}</dd>
        <dt>Avisar</dt>
        <dd>
          {TELL[task.tell]}
          {task.mail && task.tell !== 'never' && ', también por correo'}
        </dd>
      </dl>
      <Sec title="Ejecuciones">
        <Runs task={task} />
      </Sec>
    </>
  );
}
