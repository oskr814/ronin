import { grouped, listed, type ListedCommand } from '@ui/app-file/commands.js';
import { DATABASE_ICON, LINK_ICON } from '@apps/dashboard/src/lib/icons.js';
import { Field, FormCard, Tool, type FormProps } from './fields.js';

const CARDS = {
  install: { title: 'Instalación', placeholder: 'npm install', withServices: 'Corre mientras levantan los servicios.', alone: 'Lo primero que corre.' },
  commands: {
    title: 'Comandos',
    placeholder: 'npm run migrate',
    withServices: 'Corren en orden, con los servicios listos y antes de las aplicaciones.',
    alone: 'Corren en orden, antes de las aplicaciones.',
  },
};

// A list of commands, one per line and in order. The ones that run at the
// same time share the number of the first, joined by a line.
export function CommandsCard({ file, bad, set, at }: FormProps & { at: keyof typeof CARDS }) {
  const card = CARDS[at];
  const list = listed(file[at]);
  const put = (next: ListedCommand[]) => set({ ...file, [at]: grouped(next) });
  const edit = (i: number, patch: Partial<ListedCommand>) => put(list.map((command, j) => (j === i ? { ...command, ...patch } : command)));

  const move = (i: number, by: number) => {
    const next = [...list];
    const [command] = next.splice(i, 1);
    next.splice(i + by, 0, command!);
    put(next);
  };

  const numberOf = (i: number) => list.slice(0, i + 1).filter((command) => !command.along).length;

  return (
    <FormCard title={card.title} lead={file.compose ? card.withServices : card.alone}>
      {list.length ? (
        <ol className="mf-cmds">
          {list.map((command, i) => (
            <li key={i} className={`${command.along ? 'along' : ''}${list[i + 1]?.along ? ' more' : ''}`}>
              <span className="n" aria-hidden="true">
                {command.along ? null : <b>{numberOf(i)}</b>}
              </span>
              <div className="mf-line">
                <Field
                  hideLabel
                  label="Comando"
                  value={command.run}
                  placeholder={card.placeholder}
                  bad={bad[`${at}.${i}.run`]}
                  onChange={(run) => edit(i, { run })}
                />
                <span className="tools">
                  {at === 'commands' && file.compose ? (
                    <button
                      type="button"
                      className="icon-b mf-on"
                      aria-pressed={Boolean(command.data)}
                      aria-label="Carga datos"
                      title={command.data ? 'Carga datos: se salta cuando hay una copia y se repite al recargarlos' : 'Marcar que carga datos'}
                      onClick={() => edit(i, { data: !command.data })}
                    >
                      {DATABASE_ICON}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="icon-b mf-on"
                    aria-pressed={command.along}
                    aria-label="En paralelo con el anterior"
                    title={command.along ? 'Corre en paralelo con el anterior. Separarlo' : 'Correr en paralelo con el anterior'}
                    disabled={i === 0}
                    onClick={() => edit(i, { along: !command.along })}
                  >
                    {LINK_ICON}
                  </button>
                  <Tool name="up" label="Subir" disabled={i === 0} onClick={() => move(i, -1)} />
                  <Tool name="down" label="Bajar" disabled={i === list.length - 1} onClick={() => move(i, 1)} />
                  <Tool name="close" label="Quitar" onClick={() => put(list.filter((_, j) => j !== i))} />
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="mf-add">
        <button type="button" className="btn-s" onClick={() => put([...list, { run: '', along: false }])}>
          Agregar comando
        </button>
      </div>
    </FormCard>
  );
}
