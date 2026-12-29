import { createPortal } from 'react-dom';
import { MOD } from '@ui/components/keys.js';
import { capital, type Words } from '../lib/words.js';
import { useCommonWords } from './hooks.js';
import { toggleKeysHelp } from './state.js';

// The keys' help, over the page: what each key does.

const keysHelp = (w: Words): Array<[string, Array<[string, string]>]> => [
  [
    'Moverse',
    [
      ['1 – 9', 'Ir a una pestaña'],
      ['j / k', 'Siguiente / anterior sección, comentario o archivo'],
      ['d / u', 'Media página abajo / arriba'],
      ['gg / G', 'Al inicio / al final'],
      [']p / [p', `Siguiente / anterior ${w.change.one} del agente que espera una decisión`],
    ],
  ],
  [
    `En ${w.change.a} del agente`,
    [
      ['A', 'Aprobar: aprueba y mergea (↵ confirma)'],
      ['X', `Cerrar ${w.change.the} (${MOD} ↵ confirma)`],
      ['I', 'Fuera del texto del cierre: cerrar también el issue, o no'],
    ],
  ],
  [
    'Acciones',
    [
      ['M', 'Abrir o cerrar el menú de acciones'],
      ['1 – 9', 'En el menú: pedir esa acción'],
      ['j / k', 'En el menú: la siguiente / anterior (también ↓ ↑, y ↵ la pide)'],
      [`${MOD} ↵`, 'En el diálogo de la acción: comentar'],
    ],
  ],
  [`En Issue o ${capital(w.change.one)}`, [['c', `Escribir un comentario al pie de la conversación (${MOD} ↵ lo manda, Esc sale del cuadro)`]]],
  [
    'En Archivos',
    [
      ['\\', 'Mostrar u ocultar los archivos'],
      ['v', 'Marcar el archivo como visto'],
      ['n / p', 'El siguiente hallazgo sin resolver / el anterior'],
      ['r', `Revisión, en ${w.change.many} de personas`],
      ['Esc', 'Cerrar el hallazgo'],
    ],
  ],
  [
    'General',
    [
      ['[', 'Plegar o desplegar la barra lateral'],
      ['.', 'Mostrar u ocultar el chat'],
      ['?', 'Esta ayuda'],
      ['Esc', 'Cerrar lo que esté abierto'],
    ],
  ],
];
const Keys = ({ k }: { k: string }) => <>{k.split(' ').flatMap((x, i) => [i ? ' ' : null, /^[/–]$/.test(x) ? x : <kbd key={i}>{x}</kbd>])}</>;

export function KeysHelp() {
  const w = useCommonWords();
  return createPortal(
    <div
      id="keys-help"
      className="scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) toggleKeysHelp();
      }}
    >
      <div className="dlg keys-dlg" role="dialog" aria-modal="true" aria-labelledby="keys-t">
        <h2 id="keys-t">Atajos</h2>
        {keysHelp(w).map(([h, rows]) => (
          <KeysGroup key={h} h={h} rows={rows} />
        ))}
      </div>
    </div>,
    document.body,
  );
}
const KeysGroup = ({ h, rows }: { h: string; rows: Array<[string, string]> }) => (
  <>
    <h3>{h}</h3>
    <dl>
      {rows.map(([k, what]) => (
        <KeysRow key={k + what} k={k} what={what} />
      ))}
    </dl>
  </>
);
const KeysRow = ({ k, what }: { k: string; what: string }) => (
  <>
    <dt>
      <Keys k={k} />
    </dt>
    <dd>{what}</dd>
  </>
);
