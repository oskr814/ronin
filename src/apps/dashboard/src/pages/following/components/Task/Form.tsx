import { useState } from 'react';
import { makeTask, changeTask, WEEK, type TaskInput, type TaskPageView } from '@apps/dashboard/src/lib/tasks.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Switch } from '@apps/dashboard/src/pages/settings/parts.js';
import { SAMPLES } from './samples.js';

const DAYS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const TELL = [
  ['found', 'Si encuentra algo'],
  ['always', 'Siempre'],
  ['never', 'Nunca'],
] as const;
const NEW: TaskInput = { title: '', ask: '', days: WEEK, at: '08:00', repo: null, proposes: true, tell: 'found', mail: false, enabled: true };

const short = (repo: string) => repo.split('/').at(-1);

// A task, new or changed.
export function Form({ task, repos, mailTo, onDone }: { task?: TaskPageView; repos: string[]; mailTo: string | null; onDone: (id: string | null) => void }) {
  const shell = useShell();
  const [f, setF] = useState<TaskInput>(() => {
    if (!task) return NEW;
    const { title, ask, days, at, repo, proposes, tell, mail, enabled } = task;

    return { title, ask, days, at, repo, proposes, tell, mail, enabled };
  });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<TaskInput>) => setF((now) => ({ ...now, ...patch }));
  const toggle = (day: number) => set({ days: f.days.includes(day) ? f.days.filter((d) => d !== day) : [...f.days, day].sort((a, b) => a - b) });
  const whole = Boolean(f.ask.trim() && f.title.trim() && f.days.length && f.at);
  // One it had and they no longer act in stays to be seen.
  const places = f.repo && !repos.includes(f.repo) ? [...repos, f.repo] : repos;

  const save = async () => {
    setBusy(true);
    try {
      const saved = task ? await changeTask(task.id, f) : await makeTask(f);
      shell.toast(task ? 'Guardado.' : 'Tarea creada.');
      onDone(saved.id);
    } catch (e) {
      shell.toast(`No se pudo guardar: ${(e as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <form
      className="tk-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (whole && !busy) void save();
      }}
    >
      <div className="f">
        <label htmlFor="tk-ask">Qué hacer</label>
        {!task && (
          <div className="tk-pills">
            {SAMPLES.map((sample) => (
              <button key={sample.title} type="button" aria-pressed={f.title === sample.title} onClick={() => set(sample)}>
                {sample.title}
              </button>
            ))}
          </div>
        )}
        <textarea
          id="tk-ask"
          value={f.ask}
          maxLength={4_000}
          placeholder="Por ejemplo: revisa los errores nuevos y propón un issue para los que afectan a clientes"
          onChange={(e) => set({ ask: e.target.value })}
        />
      </div>
      <div className="f">
        <label htmlFor="tk-title">Nombre</label>
        <input id="tk-title" className="aj-in" value={f.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} />
      </div>
      <div className="f" role="group" aria-label="Cuándo">
        <b>Cuándo</b>
        <div className="tk-pills tk-days">
          {DAYS.map((name, i) => (
            <button key={name} type="button" aria-pressed={f.days.includes(i + 1)} onClick={() => toggle(i + 1)}>
              {name}
            </button>
          ))}
        </div>
        <label className="tk-line">
          a las
          <input className="aj-in" type="time" required value={f.at} onChange={(e) => set({ at: e.target.value })} aria-label="Hora" />
        </label>
      </div>
      <div className="f">
        <label htmlFor="tk-repo">Dónde</label>
        <select id="tk-repo" className="aj-in" value={f.repo ?? ''} onChange={(e) => set({ repo: e.target.value || null })}>
          <option value="">Todo el workspace</option>
          {places.map((repo) => (
            <option key={repo} value={repo}>
              {short(repo)}
            </option>
          ))}
        </select>
        <small>Lee solo lo que ves tú.</small>
      </div>
      <div className="f" role="radiogroup" aria-label="Qué puede hacer">
        <b>Qué puede hacer</b>
        <label className="tk-radio">
          <input type="radio" name="tk-can" checked={!f.proposes} onChange={() => set({ proposes: false })} />
          <span>Solo informar</span>
        </label>
        <label className="tk-radio">
          <input type="radio" name="tk-can" checked={f.proposes} onChange={() => set({ proposes: true })} />
          <span>Informar y proponer issues</span>
          <small>Hasta 3 por ejecución. Ninguno se crea hasta que alguien lo apruebe.</small>
        </label>
      </div>
      <div className="f" role="group" aria-label="Avisar">
        <b>Avisar</b>
        <div className="aj-seg">
          {TELL.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={f.tell === id} onClick={() => set({ tell: id })}>
              {label}
            </button>
          ))}
        </div>
        {f.tell === 'never' ? (
          <small>Queda en el chat, sin marcarse como nuevo.</small>
        ) : (
          mailTo && (
            <div className="tk-line">
              <Switch on={f.mail} label="También por correo" onToggle={() => set({ mail: !f.mail })} />
              También por correo
            </div>
          )
        )}
      </div>
      <div className="tk-line">
        <button type="submit" className="btn-s primary" disabled={!whole || busy}>
          {task ? 'Guardar' : 'Crear la tarea'}
        </button>
        <button type="button" className="btn-s" onClick={() => onDone(task?.id ?? null)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
