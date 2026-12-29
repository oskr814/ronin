import { useState, type ReactNode } from 'react';
import { appNameOf } from '@ui/app-file/problems.js';
import type { AppEntry } from '@ui/app-file/types.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { Chevron } from '@ui/components/Chevron.js';
import { Field, FormCard, Tool, type FormProps } from './fields.js';

type Bad = FormProps['bad'];

function AppRow({
  app,
  at,
  bad,
  readOnly,
  settings,
  edit,
  drop,
}: {
  app: AppEntry;
  at: string;
  bad: Bad;
  readOnly: boolean;
  settings: ReactNode;
  edit: (patch: Partial<AppEntry>) => void;
  drop: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const wrongAlias = bad[`${at}.alias`];
  const open = opened || Boolean(wrongAlias);
  const name = appNameOf(app) || 'la aplicación';

  return (
    <div className="mf-app">
      <div className="mf-line">
        <fieldset disabled={readOnly}>
          <Field
            label={app.alias ? `Comando de ${app.alias}` : 'Comando'}
            value={app.run}
            placeholder="npm run dev"
            bad={bad[`${at}.run`]}
            onChange={(run) => edit({ run })}
          />
          <Field label="URL" value={app.url} placeholder="http://localhost:3000" bad={bad[`${at}.url`]} onChange={(url) => edit({ url })} />
        </fieldset>
        <span className="tools">
          <button
            type="button"
            className="icon-b"
            aria-expanded={open}
            aria-label={`Alias, portal y bitácora de ${name}`}
            title="Alias, portal y bitácora"
            onClick={() => setOpened(!open)}
          >
            <Chevron open={open} />
          </button>
          {readOnly ? null : <Tool name="close" label={`Quitar ${name}`} onClick={drop} />}
        </span>
      </div>
      {open ? (
        <div className="mf-set">
          <fieldset disabled={readOnly}>
            <Row
              label="Alias"
              desc="Con el que se ve. Sin él, se ve el comando."
              ctl={
                <input
                  className="aj-in"
                  aria-label="Alias"
                  aria-invalid={Boolean(wrongAlias)}
                  value={app.alias ?? ''}
                  placeholder={name}
                  onChange={(event) => edit({ alias: event.target.value || undefined })}
                />
              }
              wide={wrongAlias ? <small className="bad">{wrongAlias}</small> : null}
            />
          </fieldset>
          {settings ?? <p className="m mf-later">El portal y la bitácora se configuran después de guardar.</p>}
        </div>
      ) : null}
    </div>
  );
}

// The apps, each with what's set for it in its fold. `settings`: the portal
// and the bitácora of one, which it has once the manifest is saved.
export function AppsCard({ file, bad, readOnly, set, settings }: FormProps & { settings: (app: AppEntry) => ReactNode }) {
  const put = (apps: AppEntry[]) => set({ ...file, apps });
  const none = bad.apps;

  return (
    <FormCard title="Aplicaciones" lead="Arrancan todas a la vez, al final.">
      {none ? <p className="bad mf-none">{none}</p> : null}
      {file.apps.map((app, i) => (
        <AppRow
          key={i}
          app={app}
          // tone: keep (the field's place in the manifest)
          at={`apps.${i}`}
          bad={bad}
          readOnly={readOnly}
          settings={settings(app)}
          edit={(patch) => put(file.apps.map((other, j) => (j === i ? { ...other, ...patch } : other)))}
          drop={() => put(file.apps.filter((_, j) => j !== i))}
        />
      ))}
      {readOnly ? null : (
        <div className="mf-add">
          <button type="button" className="btn-s" onClick={() => put([...file.apps, { run: '', url: '' }])}>
            Agregar aplicación
          </button>
        </div>
      )}
    </FormCard>
  );
}
