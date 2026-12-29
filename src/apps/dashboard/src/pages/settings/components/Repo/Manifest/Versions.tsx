import { useState } from 'react';
import { isOldFormat } from '@ui/app-file/read.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import type { ManifestVersion } from '@apps/dashboard/src/pages/settings/model.js';

// The earlier versions of the manifest ronin keeps: who made each, why, and
// going back to one. One of the format before this one can only be read.
export function Versions({ list, revert }: { list: ManifestVersion[]; revert?: (version: ManifestVersion) => void }) {
  const [reading, setReading] = useState<string | null>(null);
  if (list.length === 0) return null;

  return (
    <details className="aj-skill-hist mf-hist">
      <summary>{list.length === 1 ? 'Una versión anterior' : `${list.length} versiones anteriores`}</summary>
      <ul>
        {list.map((version) => (
          <li key={version.at}>
            <b>{when(version.at)}</b> · {version.by}
            {version.why ? ` · ${version.why}` : ''}
            <span className="acts">
              <button className="btn-s" aria-expanded={reading === version.at} onClick={() => setReading(reading === version.at ? null : version.at)}>
                {reading === version.at ? 'Cerrar' : 'Ver'}
              </button>
              {revert && !isOldFormat(version.text) ? (
                <button className="btn-s" onClick={() => revert(version)}>
                  Volver a esta versión
                </button>
              ) : null}
            </span>
            {reading === version.at ? (
              <textarea className="mf-json" readOnly spellCheck={false} rows={12} aria-label={`Versión de ${when(version.at)}`} value={version.text} />
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
