import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { ago, useNow } from '@ui/time.js';
import { Row, Sec, SectionLink, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { isKnown, KNOWN, type Kind, type ToolText } from './catalog.js';
import { Access } from './Access.js';
import { Connect } from './Connect.js';
import { PageLink } from './PageLink.js';
import { at, useCheck, useReload, useTools, type Tool } from './query.js';
import { Repos } from './Repos.js';
import { ToolLogo } from './ToolLogo.js';

// The page of a tool (#1670): its form while it isn't connected; then whether
// it answers, who uses it, what may be asked and what was.

export function ToolPage({ slug, workspace, tool: named }: { slug: string; workspace: string; tool: string }) {
  const shell = useShell();
  const query = useTools(slug);
  const tool = query.data?.tools.find((t) => t.slug === named);
  const kind: Kind | null = (tool?.kind as Kind | undefined) ?? (named === 'otra' ? 'api' : isKnown(named) ? named : null);
  const text = kind && isKnown(kind) ? KNOWN[kind] : null;
  const title = tool?.name ?? text?.name ?? (named === 'otra' ? 'Otra herramienta' : named);
  const back = () => shell.openSettings('workspaces', at(slug));
  const crumbs = (
    <div className="aj-crumbs">
      <SectionLink to="workspaces">Workspaces</SectionLink> › <PageLink to={slug}>{workspace}</PageLink> › <PageLink to={at(slug)}>Herramientas</PageLink> ›{' '}
      <span>{title}</span>
    </div>
  );
  if (query.error || !query.data || !kind)
    return (
      <>
        {crumbs}
        {query.error ? <p className="bad">{(query.error as Error).message}</p> : null}
        {!query.error && !query.data ? <div className="empty">Cargando…</div> : null}
        {query.data && !kind ? <p className="bad">Esa herramienta no está en el workspace.</p> : null}
      </>
    );

  if (!tool)
    return (
      <>
        {crumbs}
        <Title kind={kind} title={title} />
        <p className="lead">
          {text ? `${text.what}.` : 'Cualquier API que sirva para entender un problema: se conecta con su dirección y las rutas que se permitan.'}
        </p>
        <Connect slug={slug} kind={kind} onDone={back} />
      </>
    );

  return (
    <>
      {crumbs}
      <Connected key={tool.id} slug={slug} tool={tool} text={text} repos={query.data.repos} onGone={back} />
    </>
  );
}

const Title = ({ kind, title }: { kind: string; title: string }) => (
  <h1 className="int-title">
    <ToolLogo kind={kind} name={title} />
    {title}
  </h1>
);

function Connected({ slug, tool, text, repos, onGone }: { slug: string; tool: Tool; text: ToolText | null; repos: string[]; onGone: () => void }) {
  const shell = useShell();
  const change = useChange();
  const reload = useReload(slug);
  const check = useCheck(slug, tool);
  const [editing, setEditing] = useState(false);
  const param = { slug, id: tool.id };
  const paused = tool.state === 'paused';
  const refused = tool.state === 'refused' || tool.state === 'locked';
  const tools = client.api.settings.workspaces[':slug'].tools[':id'];

  const pause = () =>
    change(async () => {
      await ok(tools.pause.$post({ param, json: { paused: !paused } }));
      await reload();
      shell.toast(paused ? `${tool.name} se puede consultar otra vez.` : `${tool.name} quedó en pausa: no se consulta hasta reanudarla.`);
    });
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Quitar ${tool.name}? Se borra su credencial, y los agentes dejan de consultarla.`)) return;
      await ok(tools.remove.$post({ param }));
      onGone();
      await reload();
      shell.toast(`Listo: ${tool.name} ya no está.`);
    });

  return (
    <>
      <div className="tool-head">
        <Title kind={tool.kind} title={tool.name} />
        <MoreActions
          items={[
            { id: 'edit', label: 'Cambiar la conexión', onPick: () => setEditing(true) },
            { id: 'pause', label: paused ? 'Reanudar' : 'Pausar', onPick: () => void pause() },
            { id: 'remove', label: 'Quitar', danger: true, onPick: () => void remove() },
          ]}
        />
      </div>
      <p className="lead">{text ? `${text.what}.` : tool.purpose}</p>
      {editing ? (
        <Connect slug={slug} kind={tool.kind as Kind} tool={tool} onDone={() => setEditing(false)} />
      ) : (
        <Sec title="Conexión">
          <Row
            label={tool.url}
            desc={tool.auth.type === 'basic' ? `Con el usuario ${tool.auth.user}` : undefined}
            ctl={
              refused ? (
                <button type="button" className="btn-s primary" onClick={() => setEditing(true)}>
                  Cambiar la credencial
                </button>
              ) : undefined
            }
            wide={<Health tool={tool} text={text} check={check} />}
          />
        </Sec>
      )}
      <Access slug={slug} tool={tool} />
      <Repos slug={slug} tool={tool} repos={repos} options={check.data?.options ?? []} />
      <Sec title="Qué puede consultar" lead="Solo lectura: no puede cambiar nada.">
        {text
          ? text.reads.map(([name, desc]) => <Row key={name} label={name} desc={desc} />)
          : tool.paths.map((path) => <Row key={path} label={<code>{path}</code>} />)}
      </Sec>
      <Uses tool={tool} />
    </>
  );
}

// Whether it answers now; what was kept of it says it while that's asked.
function Health({ tool, text, check }: { tool: Tool; text: ToolText | null; check: ReturnType<typeof useCheck> }) {
  const now = useNow();
  if (tool.state === 'paused') return <>En pausa desde {ago(tool.since, now)}: no se consulta.</>;
  if (tool.state === 'locked')
    return <span className="bad">La credencial no se puede abrir con la clave de esta instalación. Hace falta escribirla otra vez.</span>;
  if (check.isFetching && !check.data)
    return (
      <span className="tool-wait">
        <Dot cls="live" />
        Probando la conexión…
      </span>
    );
  if (check.error) return <span className="bad">{check.error instanceof ApiError ? check.error.message : 'No se pudo probar la conexión.'}</span>;
  if (!check.data) return null;

  const { options } = check.data;
  const many = text?.resource && options.length ? ` Ve ${options.length} ${options.length === 1 ? text.resource.one : text.resource.many}.` : '';

  return <span className="ok-t">Responde.{many}</span>;
}

const SHOWN = 5;

function Uses({ tool }: { tool: Tool }) {
  const now = useNow();
  if (!tool.uses.length) return null;

  return (
    <Sec title="Último uso">
      {tool.uses.slice(0, SHOWN).map((use, i) => (
        <Row
          key={i}
          label={use.login ? `${use.login}, en el chat` : `Una corrida de ${use.repo.split('/')[1]}${use.item ?? ''}`}
          desc={
            <>
              <code>{use.path}</code>
              {use.error ? <span className="bad"> {use.error}</span> : null}
            </>
          }
          ctl={<span className="aj-ro">{ago(use.at, now)}</span>}
        />
      ))}
    </Sec>
  );
}
