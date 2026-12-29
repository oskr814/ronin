import { Glyph } from '../Glyph.js';
import './data-load.css';
import type { ReactNode } from 'react';
import type { DataRow } from './types.js';

// The data of a preview as it's loaded (#1586), under the answer that loads
// it: a line for each, with the screen it's seen on. One that fails says why,
// and the rest go on.
export function DataLoad({
  rows,
  place,
  onRetry,
}: {
  rows: DataRow[];
  place: (where: NonNullable<DataRow['where']>) => ReactNode;
  onRetry?: (id: string) => void;
}) {
  return (
    <ul className="cv-data" aria-label="Datos de la preview">
      {rows.map((row) => (
        <li key={row.id} className={row.state}>
          <Mark state={row.state} />
          <span className="what">
            {row.what}
            {row.total !== undefined && row.state === 'loading' && (
              <span className="n">
                {row.done ?? 0} de {row.total}
              </span>
            )}
            {row.why && <span className="reason">{row.why}</span>}
          </span>
          {row.state === 'failed' && onRetry && !row.final ? (
            <button type="button" className="btn-s" onClick={() => onRetry(row.id)}>
              Volver a intentar
            </button>
          ) : (
            row.where && (row.state === 'done' || (row.done ?? 0) > 0) && place(row.where)
          )}
        </li>
      ))}
    </ul>
  );
}

function Mark({ state }: { state: DataRow['state'] }) {
  if (state === 'loading') return <span className="dot live" role="img" aria-label="Cargando" />;
  if (state === 'done') return <Glyph name="check" label="Listo" />;
  if (state === 'failed') return <Glyph name="close" label="No se pudo" />;

  return <span className="dot" role="img" aria-label="En espera" />;
}
