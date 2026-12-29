import { useState, type ReactNode } from 'react';
import { appNameOf, cdOf } from '@ui/app-file/problems.js';
import type { AppEntry } from '@ui/app-file/types.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { Chevron } from '@ui/components/Chevron.js';
import { MultiSelect } from '@ui/components/MultiSelect.js';
import { Field, FormCard, Tool, type FormProps } from './fields.js';

type Bad = FormProps['bad'];

function AppRow({
  app,
  others,
  selects,
  at,
  bad,
  readOnly,
  settings,
  edit,
  drop,
}: {
  app: AppEntry;
  // The rest of the file's, by name.
  others: string[];
  // Whether the file says what its apps need: only then which ones come up is chosen.
  selects: boolean;
  at: string;
  bad: Bad;
  readOnly: boolean;
  settings: ReactNode;
  edit: (patch: Partial<AppEntry>) => void;
  drop: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const wrongAlias = bad[`${at}.alias`];
  const wrongPath = bad[`${at}.path`];
  const wrongNeeds = bad[`${at}.needs`];
  const open = opened || Boolean(wrongAlias ?? wrongPath ?? wrongNeeds);
  const needs = app.needs ?? [];
  const need = (other: string, on: boolean) => {
    const next = on ? [...needs, other] : needs.filter((n) => n !== other);
    edit({ needs: next.length ? next : undefined });
  };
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
            aria-label={`Más de ${name}`}
            title="Alias, ruta, qué necesita, portal y bitácora"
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
            <Row
              label="Ruta"
              desc="Dónde están sus archivos: arranca cuando el cambio los toca."
              ctl={
                <input
                  className="aj-in mono"
                  aria-label="Ruta"
                  aria-invalid={Boolean(wrongPath)}
                  spellCheck={false}
                  value={app.path ?? ''}
                  placeholder="Todo el repositorio"
                  onChange={(event) => edit({ path: event.target.value || undefined })}
                />
              }
              wide={
                wrongPath ? (
                  <small className="bad">{wrongPath}</small>
                ) : selects && !app.path ? (
                  <small className="m">Sin ruta, arranca en todas las previews.</small>
                ) : null
              }
            />
            {others.length ? (
              <Row
                label="Necesita"
                desc="Las que arrancan con ella."
                ctl={
                  <MultiSelect
                    id={`needs-${at}`}
                    label="Necesita"
                    empty="Ninguna"
                    disabled={readOnly}
                    options={[...others, ...needs.filter((n) => !others.includes(n))].map((other) => ({ value: other, on: needs.includes(other) }))}
                    onToggle={need}
                  />
                }
                wide={wrongNeeds ? <small className="bad">{wrongNeeds}</small> : null}
              />
            ) : null}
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
  // Until one says what it needs, there's no telling which can go without the rest.
  const selects = file.apps.some((app) => app.needs?.length);
  // Another name goes along to the ones that need it; and `cd` says the folder, until somebody writes it.
  const change = (i: number, patch: Partial<AppEntry>) => {
    const before = file.apps[i]!;
    const after = { ...before, ...patch };
    if (patch.run !== undefined && (before.path ?? '') === cdOf(before)) after.path = cdOf(after) || undefined;
    const [was, is] = [appNameOf(before), appNameOf(after)];
    put(
      file.apps.map((other, j) =>
        j === i ? after : is && other.needs?.includes(was) ? { ...other, needs: other.needs.map((n) => (n === was ? is : n)) } : other,
      ),
    );
  };
  const drop = (i: number) => {
    const gone = appNameOf(file.apps[i]!);
    put(
      file.apps
        .filter((_, j) => j !== i)
        .map((other) => {
          if (!other.needs?.includes(gone)) return other;

          const needs = other.needs.filter((n) => n !== gone);

          return { ...other, needs: needs.length ? needs : undefined };
        }),
    );
  };

  return (
    <FormCard title="Aplicaciones" lead={selects ? 'Al final arrancan las que toca el cambio y las que esas necesitan.' : 'Arrancan todas a la vez, al final.'}>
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
          others={file.apps.flatMap((other, j) => (j !== i && appNameOf(other) ? [appNameOf(other)] : []))}
          selects={selects}
          edit={(patch) => change(i, patch)}
          drop={() => drop(i)}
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
