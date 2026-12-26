import { useRef } from 'react';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { ago } from '@ui/time.js';

// The sites the repo's agents go out to: the ones added, and the ones they
// went to that aren't on the list, to add with a click.
export function Egress({ r, save }: { r: Repo; save: (body: Record<string, unknown>) => Promise<void> }) {
  const { allowed, seen } = r.egress;
  const input = useRef<HTMLInputElement | null>(null);
  const allow = (host: string) => save({ egressHosts: [...allowed, host] });
  const add = onCommit<HTMLInputElement>((el) => {
    const host = el.value.trim();
    if (!host) return;
    void allow(host).then(() => {
      if (input.current) input.current.value = '';
    });
  });

  return (
    <Sec
      title="Salida a Internet"
      lead="Los sitios a los que van los agentes de este repositorio. En esta versión no se bloquea ninguno: los que no están permitidos se anotan aquí, para permitir los que hagan falta antes de que se bloqueen."
    >
      <Row
        label="Permitir un sitio"
        desc="Solo su nombre, sin https://. Con *. adelante valen todos los que cuelgan de él. El modelo del agente y los registros de paquetes, como npm o PyPI, ya están permitidos."
        ctl={
          <input
            className="aj-in mono"
            data-ajegress="add"
            placeholder="docs.example.com"
            aria-label="Permitir un sitio"
            ref={(el) => {
              input.current = el;
              add(el);
            }}
          />
        }
      />
      {allowed.map((host) => (
        <Row
          key={host}
          sub
          label={<code>{host}</code>}
          desc="Permitido"
          ctl={
            <button className="btn-s" aria-label={`Quitar ${host}`} onClick={() => void save({ egressHosts: allowed.filter((h) => h !== host) })}>
              Quitar
            </button>
          }
        />
      ))}
      {seen.map((s) => (
        <Row
          key={s.host}
          sub
          label={<code>{s.host}</code>}
          desc={`Sin permitir · ${s.runs === 1 ? 'una corrida' : `${s.runs} corridas`} · la última, ${s.lastLabel}, ${ago(s.lastAt)}`}
          ctl={
            <button className="btn-s" aria-label={`Permitir ${s.host}`} onClick={() => void allow(s.host)}>
              Permitir
            </button>
          }
        />
      ))}
    </Sec>
  );
}
