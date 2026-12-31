import type { Repo, RepoApp } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Switch } from '@apps/dashboard/src/pages/settings/parts.js';

// What's set for one application, outside its manifest: its place in
// the portal. In its fold of the manifest's form.
export function AppCard({ a, r, alias, save }: { alias?: string; a: RepoApp; r: Repo; save: (body: Record<string, unknown>) => Promise<void> }) {
  const lastInPortal = a.portal && r.apps.filter((x) => x.portal).length === 1;
  const toggle = (on: boolean) => save({ app: { id: a.id, portal: !on } });
  const text = (key: 'name' | 'description') => onCommit<HTMLInputElement>((el) => void save({ app: { id: a.id, [key]: el.value } }));

  return (
    <>
      <Row
        label="En Pedidos"
        desc={
          lastInPortal ? 'Es la única aplicación en la que se puede pedir en este repositorio: hace falta al menos una.' : 'Quien pide ajustes puede elegirla.'
        }
        ctl={
          <Switch
            on={a.portal}
            data-ajapp={a.id}
            data-f="portal"
            label={`${a.id} en Pedidos`}
            disabled={lastInPortal || (!a.inManifest && !a.portal)}
            onToggle={() => void toggle(a.portal)}
          />
        }
      />
      {a.portal ? (
        <>
          <Row
            label="Nombre en Pedidos"
            desc="Con el que la ve quien pide."
            ctl={
              <input
                className="aj-in"
                maxLength={80}
                data-ajapp={a.id}
                data-f="name"
                defaultValue={a.name ?? ''}
                placeholder={alias ?? a.id}
                aria-label={`Nombre de ${a.id} en Pedidos`}
                ref={text('name')}
              />
            }
          />
          <Row
            label="Descripción"
            desc="Una línea debajo del nombre, para saber cuál elegir."
            ctl={
              <input
                className="aj-in aj-wide"
                maxLength={200}
                data-ajapp={a.id}
                data-f="description"
                defaultValue={a.description ?? ''}
                placeholder="Opcional"
                aria-label={`Descripción de ${a.id}`}
                ref={text('description')}
              />
            }
          />
        </>
      ) : null}
    </>
  );
}
