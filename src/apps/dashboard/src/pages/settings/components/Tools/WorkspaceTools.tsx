import { Chip } from '../Integrations/Chip.js';
import { KINDS, KNOWN } from './catalog.js';
import { at, useTools, type Tool } from './query.js';
import { PageLink } from './PageLink.js';
import { ToolLogo } from './ToolLogo.js';

// Ajustes → Workspaces → <workspace> → Herramientas (#1670): the services its
// agents may look at, besides the code and the issues. Optional, all of them.

export function WorkspaceTools({ slug }: { slug: string }) {
  const query = useTools(slug);
  if (query.error) return <p className="bad">{(query.error as Error).message}</p>;
  if (!query.data) return <div className="empty">Cargando…</div>;

  const { tools } = query.data;
  const left = KINDS.filter((kind) => !tools.some((tool) => tool.kind === kind));

  return (
    <>
      <p className="lead">
        Más información para el agente, además del código y los issues: errores en producción, builds, logs. Son opcionales y solo para consultar.
      </p>
      {tools.length ? (
        <section className="aj-sec">
          <h2>Conectadas</h2>
          <div className="aj-card">
            {tools.map((tool) => (
              <PageLink key={tool.id} className="tool-row" to={at(slug, tool.slug)} data-tool={tool.slug}>
                <span className="int-logo-box">
                  <ToolLogo kind={tool.kind} name={tool.name} />
                </span>
                <span className="t">
                  <b>{tool.name}</b>
                  <small>{usedBy(tool)}</small>
                </span>
                <State tool={tool} />
              </PageLink>
            ))}
          </div>
        </section>
      ) : null}
      <section className="aj-sec">
        <h2>{tools.length ? 'Agregar' : 'Para empezar'}</h2>
        <div className="int-cards">
          {left.map((kind) => (
            <PageLink key={kind} className="int-card tool" to={at(slug, kind)} data-tool={kind}>
              <span className="int-logo-box">
                <ToolLogo kind={kind} name={KNOWN[kind].name} />
              </span>
              <span className="int-card-t">
                <b>{KNOWN[kind].name}</b>
                <small>{KNOWN[kind].what}</small>
              </span>
            </PageLink>
          ))}
          <PageLink className="int-card tool" to={at(slug, 'otra')} data-tool="otra">
            <span className="int-logo-box">
              <ToolLogo kind="api" name="Otra" />
            </span>
            <span className="int-card-t">
              <b>Otra</b>
              <small>Cualquier API, con las rutas que se permitan</small>
            </span>
          </PageLink>
        </div>
      </section>
    </>
  );
}

const usedBy = (tool: Tool) =>
  tool.access === 'workspace' ? 'Todo el workspace' : tool.repos.map((r) => r.repo.split('/')[1]).join(', ') || 'Ningún repositorio';

export function State({ tool }: { tool: Tool }) {
  if (tool.state === 'refused' || tool.state === 'locked') return <Chip good={false}>○ Sin acceso</Chip>;
  if (tool.state === 'paused') return <Chip good={null}>En pausa</Chip>;
  if (tool.access === 'repos' && !tool.repos.length) return <Chip good={null}>Falta elegir repositorios</Chip>;

  return <Chip good>● Conectada</Chip>;
}
