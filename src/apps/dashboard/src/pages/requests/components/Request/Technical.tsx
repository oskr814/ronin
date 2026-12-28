import { Glyph } from '@ui/components/Glyph.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { facts, paragraphs } from './DevDecide/model.js';
import { PrototypeLink } from './PrototypeLink.js';
import { Patch } from './Patch.js';

const Block = ({ title, text }: { title: string; text?: string | null }) =>
  text ? (
    <>
      <h4>{title}</h4>
      {paragraphs(text).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </>
  ) : null;

const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <>
      <h4>{title}</h4>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </>
  ) : null;

// What's behind a request, for the team: what would change and with which
// tests, the risks, the files, what was read in the code, and the diff of
// each prototype. A reproduction's is in Reproducción.
export function Technical({ d }: { d: Detail }) {
  const { team, tests, scope } = facts(d);
  const v = d.verdict;

  return (
    <div className="pd-doc">
      {v?.kind === 'big' ? <Block title="Por qué es para el equipo" text={v.reason} /> : <Block title="Qué cambia" text={v?.proposal} />}
      <Block title="Cómo reproducirlo" text={d.bug?.steps} />
      <List title="Cambios" items={team?.changes ?? []} />
      {tests.length > 0 && (
        <>
          <h4>Pruebas</h4>
          <ul className="pd-dc-tests">
            {tests.map((t, i) => (
              <li key={i} className={t.ok ? 'ok' : 'warn'}>
                <span className="i">{t.ok ? <Glyph name="check" label="Pasó" /> : '!'}</span>
                <span>{t.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <List title="Riesgos" items={team?.risks ?? []} />
      {scope && (
        <>
          <h4>Archivos</h4>
          <div className="pd-dc-files">
            {scope.files.map((f) => (
              <div key={f.path}>
                <span>{f.path}</span>
                <span className="add">+{f.add}</span>
                <span className="del">−{f.del}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <Block title="Resumen técnico" text={v?.summary} />
      <Block title="Lo que se le pidió al prototipo" text={v?.instruction} />
      {d.prototypes.map((p) => (
        <div key={p.round}>
          <h4>
            Prototipo {p.round} · {when(p.at)}
          </h4>
          <p>{p.summary}</p>
          {p.html ? (
            <PrototypeLink n={d.number} round={p.round} />
          ) : p.patch ? (
            <Patch n={d.number} of="prototype" round={p.round} />
          ) : (
            <p className="m">Sin diff: el después es una maqueta.</p>
          )}
        </div>
      ))}
    </div>
  );
}
