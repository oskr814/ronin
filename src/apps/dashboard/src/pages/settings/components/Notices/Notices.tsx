import { useState } from 'react';
import { deviceName, keptHere, supportHere, turnOff, turnOn, type Support } from '@apps/dashboard/src/lib/notices/device.js';
import { changeNotices, removeNoticesIn, setNotices, testNotices, useNotices, type NoticesView } from '@apps/dashboard/src/lib/notices/query.js';
import { ago } from '@ui/time.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// The browser's notices (#1197): the devices they arrive at, and what they tell.

type Kind = keyof NoticesView['kinds'];

const GROUPS: Array<{ title: string; kinds: Array<[Kind, string, string?]> }> = [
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
];

// Without it on, why, and what to do about it.
const HERE: Record<Exclude<Support, 'on'>, { label: string; desc: string }> = {
  ask: { label: 'Este dispositivo', desc: 'Llegan aunque el tablero esté cerrado.' },
  blocked: {
    label: 'Bloqueados en este navegador',
    desc: 'Se permiten desde la barra de direcciones, en los permisos del sitio. Después, recarga la página.',
  },
  iphone: { label: 'Falta agregar el tablero a la pantalla de inicio', desc: 'En iPhone y iPad, los avisos solo llegan desde ahí.' },
  insecure: { label: 'No disponibles en esta dirección', desc: 'El navegador solo los permite con https.' },
  unsupported: { label: 'No disponibles en este navegador', desc: 'Se pueden activar en otro navegador o en otro dispositivo.' },
};

function Here({ me, view, support, onChange }: { me: string; view: NoticesView; support: Support; onChange: () => void }) {
  const shell = useShell();
  const change = useChange();
  const [busy, setBusy] = useState<'test' | 'change' | null>(null);
  const during = async (run: () => Promise<void>, doing: 'test' | 'change' = 'change') => {
    setBusy(doing);
    await change(run, (message) => message);
    setBusy(null);
    onChange();
  };
  const own = view.devices.find((device) => device.id === keptHere()?.id);

  if (support === 'on' && own)
    return (
      <Row
        label={own.name}
        desc="Este dispositivo"
        ctl={
          <>
            <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void during(() => testNotices(own.id), 'test')}>
              {busy === 'test' ? 'Probando…' : 'Probar'}
            </button>
            <button
              type="button"
              className="btn-s"
              disabled={busy !== null}
              onClick={() =>
                void during(async () => {
                  const now = await turnOff();
                  if (now) setNotices(now);
                })
              }
            >
              Quitar
            </button>
          </>
        }
      />
    );

  const { label, desc } = HERE[support === 'on' ? 'ask' : support];
  const activate = async () => {
    const now = await turnOn(me, view.key!);
    if (now) setNotices(now);
    shell.toast(now ? 'Avisos activados en este dispositivo.' : 'El navegador no dio permiso.');
  };

  return (
    <Row
      label={support === 'ask' || support === 'on' ? deviceName() : label}
      desc={desc}
      ctl={
        support === 'ask' || support === 'on' ? (
          <button type="button" className="btn-s primary" disabled={busy !== null || !view.key} onClick={() => void during(activate)}>
            Activar
          </button>
        ) : null
      }
      wide={
        support === 'iphone' ? (
          <ol className="aj-steps">
            <li>
              En Safari, toca <b>Compartir</b>.
            </li>
            <li>
              Elige <b>Agregar a inicio</b>.
            </li>
            <li>Abre el tablero desde su icono y vuelve aquí para activarlos.</li>
          </ol>
        ) : undefined
      }
    />
  );
}

export function Notices({ me }: { me: string }) {
  const change = useChange();
  const { data: view, error } = useNotices();
  const [support, setSupport] = useState(() => supportHere(me));
  if (error) return <div className="aj-note warn">No se pudieron leer los avisos: {error.message}</div>;
  if (!view) return null;

  const others = view.devices.filter((device) => support !== 'on' || device.id !== keptHere()?.id);

  return (
    <>
      <Sec title="Dispositivos" lead="Los avisos del navegador se activan en cada computadora o teléfono.">
        <Here me={me} view={view} support={support} onChange={() => setSupport(supportHere(me))} />
        {others.map((device) => (
          <Row
            key={device.id}
            label={device.name}
            desc={device.toldAt ? `Último aviso, ${ago(device.toldAt)}` : 'Sin avisos todavía'}
            ctl={
              <button type="button" className="btn-s" onClick={() => void change(() => removeNoticesIn(device.id))}>
                Quitar
              </button>
            }
          />
        ))}
      </Sec>
      {GROUPS.map(({ title, kinds }) => (
        <Sec key={title} title={title}>
          {kinds.map(([kind, label, desc]) => (
            <Row
              key={kind}
              label={label}
              desc={desc}
              ctl={<Switch on={view.kinds[kind]} label={label} onToggle={() => void change(() => changeNotices({ kind, on: !view.kinds[kind] }))} />}
            />
          ))}
        </Sec>
      ))}
      <Sec title="Cómo se ven">
        <Row
          label="Mostrar el detalle"
          desc={view.detail ? 'El aviso lleva el título del trabajo, también con la pantalla bloqueada.' : 'El aviso solo dice que algo te espera.'}
          ctl={<Switch on={view.detail} label="Mostrar el detalle" onToggle={() => void change(() => changeNotices({ detail: !view.detail }))} />}
        />
      </Sec>
    </>
  );
}
