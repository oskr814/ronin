import { changeNotices, type NoticesView } from '@apps/dashboard/src/lib/notices/query.js';
import { onCommit, Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// When the browser's come, and how much they say (#1197).

const HOUR = /^\d\d:\d\d$/;

export function Hours({ view: { quiet, detail } }: { view: NoticesView }) {
  const change = useChange();
  const save = (patch: Partial<Pick<NoticesView['quiet'], 'on' | 'from' | 'to' | 'weekend'>>) => void change(() => changeNotices({ quiet: patch }));
  const time = (which: 'from' | 'to', label: string) => (
    <input
      key={quiet[which]}
      className="aj-in"
      type="time"
      required
      defaultValue={quiet[which]}
      aria-label={label}
      ref={onCommit((el) => HOUR.test(el.value) && save({ [which]: el.value }))}
    />
  );

  return (
    <Sec title="Cuándo y cómo" lead={`Solo para los del navegador, en la hora del equipo (${quiet.timezone}).`}>
      <Row
        label="Sin avisos fuera de horario"
        desc="Lo urgente llega igual, y también lo que pidas a esa hora. Lo demás se junta en un aviso al empezar el día."
        ctl={
          <span className="av-hours">
            {quiet.on && (
              <>
                {time('from', 'Desde')} a {time('to', 'Hasta')}
              </>
            )}
            <Switch on={quiet.on} label="Sin avisos fuera de horario" onToggle={() => save({ on: !quiet.on })} />
          </span>
        }
      />
      <Row
        label="Tampoco el fin de semana"
        desc="Con la misma excepción."
        ctl={<Switch on={quiet.weekend} label="Tampoco el fin de semana" onToggle={() => save({ weekend: !quiet.weekend })} />}
      />
      <Row
        label="Mostrar el detalle"
        desc={detail ? 'El aviso lleva el título del trabajo, también con la pantalla bloqueada.' : 'El aviso solo dice que algo te espera.'}
        ctl={<Switch on={detail} label="Mostrar el detalle" onToggle={() => void change(() => changeNotices({ detail: !detail }))} />}
      />
    </Sec>
  );
}
