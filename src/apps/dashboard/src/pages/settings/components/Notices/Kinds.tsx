import { useState } from 'react';
import { changeNotices, type NoticesView } from '@apps/dashboard/src/lib/notices/query.js';
import { repoShort } from '@apps/dashboard/src/shell/state.js';
import { useRepoColor } from '@apps/dashboard/src/shell/hooks.js';
import { Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// What's told, and by which way (#1197): on the browser, and by email where there is one.

type Kind = keyof NoticesView['kinds'];
type MailKind = keyof NonNullable<NoticesView['mail']>['kinds'];

interface Group {
  title: string;
  kinds: Array<[Kind, string, string?]>;
}

const OWN: Group[] = [
  {
    title: 'Te necesita',
    kinds: [
      ['block', 'Un trabajo tuyo se bloqueó', 'O no se pudo terminar.'],
      ['review', 'Un cambio espera tu review o tu merge', 'El de un trabajo tuyo, o uno en el que te la pidieron.'],
      ['urgent', 'Un aviso urgente', 'La rama principal rota, un error que crece o una alerta crítica. Se activan en Seguimiento.'],
    ],
  },
  {
    title: 'Terminó lo que pediste',
    kinds: [
      ['answer', 'Una respuesta del chat', 'Solo si ya no estabas mirando.'],
      ['preview', 'Una preview lista, o que falló'],
    ],
  },
  {
    title: 'Resumen y tareas',
    kinds: [
      ['brief', 'El resumen de la mañana', 'Sin novedades, no avisa. Se activa en Seguimiento.'],
      ['task', 'Una tarea programada', 'Cada tarea dice cuándo avisa.'],
    ],
  },
];
const TEAM: Group = {
  title: 'Del equipo',
  kinds: [
    ['request', 'Un pedido que espera al equipo', 'Por decidir, o con una respuesta de quien lo pidió.'],
    ['meeting', 'Propuestas de una reunión'],
    ['others', 'Un trabajo de otra persona se bloqueó'],
  ],
};
// What's different by email.
const BY_MAIL: Partial<Record<Kind, string>> = {
  brief: 'Por correo, también los avisos urgentes.',
  task: 'Por correo, si lo dice la tarea.',
  others: 'Por correo, también los tuyos.',
};

function MailCell({ kind, label, mail }: { kind: Kind; label: string; mail: NonNullable<NoticesView['mail']> }) {
  const change = useChange();
  const state = kind in mail.kinds ? mail.kinds[kind as MailKind] : null;
  if (state === null) return <span className="m">—</span>;
  const on = state !== 'off';

  return (
    <Switch
      on={on}
      label={`${label}, por correo`}
      disabled={!mail.to && !on}
      onToggle={() => void change(() => changeNotices({ mail: kind as MailKind, on: !on }))}
    />
  );
}

function Table({ group: { title, kinds }, view, children }: { group: Group; view: NoticesView; children?: React.ReactNode }) {
  const change = useChange();
  const { mail } = view;

  return (
    <section className="aj-sec">
      <div className="aj-card">
        <table className="av-t">
          <thead>
            <tr>
              <th scope="col">{title}</th>
              <th scope="col">Navegador</th>
              {mail && <th scope="col">Correo</th>}
            </tr>
          </thead>
          <tbody>
            {kinds.map(([kind, label, desc]) => {
              const partly = mail && kind in mail.kinds && mail.kinds[kind as MailKind] === 'some';
              const said = [desc, mail && BY_MAIL[kind], partly && 'Por correo llega solo una parte, como estaba elegido antes.'].filter(Boolean);

              return (
                <tr key={kind}>
                  <td>
                    <b>{label}</b>
                    {said.length > 0 && <small>{said.join(' ')}</small>}
                  </td>
                  <td>
                    <Switch
                      on={view.kinds[kind]}
                      label={`${label}, en el navegador`}
                      onToggle={() => void change(() => changeNotices({ kind, on: !view.kinds[kind] }))}
                    />
                  </td>
                  {mail && (
                    <td>
                      <MailCell kind={kind} label={label} mail={mail} />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {children}
      </div>
    </section>
  );
}

// Each change draws the page again (parts.tsx): the list stays open to go on choosing.
let choosing = false;

// Of which repositories the team's are, by either way.
function Repos({ repos }: { repos: NoticesView['repos'] }) {
  const change = useChange();
  const repoColor = useRepoColor();
  const [open, setOpen] = useState(choosing);
  const toggle = () => {
    choosing = !open;
    setOpen(choosing);
  };
  const on = repos.filter((one) => one.on);
  const said = on.length === repos.length ? 'Todos' : on.map((one) => repoShort(one.repo)).join(', ') || 'Ninguno';

  return (
    <>
      <div className="aj-row">
        <div className="l">
          <b>Repositorios</b>
          <small>{said}</small>
        </div>
        <div className="ctl">
          <button type="button" className="btn-s" aria-expanded={open} onClick={toggle}>
            {open ? 'Listo' : 'Elegir repositorios'}
          </button>
        </div>
      </div>
      {open &&
        repos.map(({ repo, on: shown }) => (
          <div key={repo} className="aj-row sub">
            <div className="l">
              <span>
                <i className="aj-sq" style={{ background: repoColor(repo) }} />
                {repo}
              </span>
            </div>
            <div className="ctl">
              <Switch on={shown} label={`Avisos de ${repo}`} onToggle={() => void change(() => changeNotices({ repo, on: !shown }))} />
            </div>
          </div>
        ))}
    </>
  );
}

export function Kinds({ view }: { view: NoticesView }) {
  return (
    <>
      {OWN.map((group) => (
        <Table key={group.title} group={group} view={view} />
      ))}
      {view.repos.length > 0 && (
        <Table group={TEAM} view={view}>
          <Repos repos={view.repos} />
        </Table>
      )}
    </>
  );
}
