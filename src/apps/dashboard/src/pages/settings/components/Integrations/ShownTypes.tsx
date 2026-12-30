import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Integrations as IntegrationsData, ShownAs } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { keyOf, queryOf } from './query.js';

// Qué se muestra (#1615): how each type of the tracker is listed, a row per
// type, the same for every integration. One that can only be one thing says
// it, without a select.

const NAMES: Record<ShownAs, string> = { issue: 'Issue', project: 'Proyecto', hidden: 'No se muestra' };

export function ShownTypes({ x, tracker }: { x: IntegrationsData; tracker: 'github' | 'jira' | 'linear' }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const workspace = useSettingsView().workspace || null;
  const view = x.shown?.[tracker];
  if (!view) return null;

  const save = (type: string, name: string, shown: ShownAs) =>
    change(async () => {
      const json = { connection: view.connection, type, shown };
      const data = (await ok(client.api.settings.integrations[tracker].shown.$post({ ...queryOf(workspace), json }))) as unknown as IntegrationsData;
      queryClient.setQueryData(keyOf(workspace), data);
      shell.toast(`Guardado: ${name}, ${NAMES[shown].toLowerCase()}.`);
    });

  return (
    <Sec
      title="Qué se muestra"
      lead="Cómo sale cada tipo en la barra lateral y en el buscador. Lo que no se muestra se abre igual por su clave o su enlace, y un trabajo ya delegado se sigue viendo."
    >
      {view.types.map((t) => (
        <Row
          key={t.id}
          label={t.name}
          ctl={
            t.options.length > 1 ? (
              <select
                className="aj-in"
                aria-label={`Cómo se muestra: ${t.name}`}
                data-intshown={t.id}
                value={t.shown}
                onChange={(event) => void save(t.id, t.name, event.target.value as ShownAs)}
              >
                {t.options.map((o) => (
                  <option key={o} value={o}>
                    {NAMES[o]}
                  </option>
                ))}
              </select>
            ) : (
              <span className="aj-ro">{NAMES[t.shown]}</span>
            )
          }
        />
      ))}
    </Sec>
  );
}
