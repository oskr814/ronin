import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { DomainError } from '@platform/errors.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { KINDS } from '@platform/tools/site.js';
import { toolGet, type ToolGet } from '@platform/tools/request.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { authOf, fieldsOf, type ToolFields } from '@domains/workspaces/tool-fields.js';
import { connectTool, setToolRepos } from '@domains/workspaces/tools.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { workspaceActionsOf, workspaceIdOf } from '../workspace.js';
import { NO_PERMISSION } from './check.js';

// A tool of the workspace asked for in the chat (#1670). The card says where
// its credential goes and what may be read there; an administrator types it
// there, and from the browser it goes to the tool's own form (connectTool):
// the agent, this row and the conversation never have it.

export const TOOL_CONNECT = 'tool-connect';

export const isToolConnect = (row: Pick<ChatAction, 'action'>) => row.action === TOOL_CONNECT;

// What the administrator writes on the card.
export interface Typed {
  user?: string;
  credential?: string;
}

// Where it is, when nobody says.
const URLS: Record<string, string> = { sentry: 'https://sentry.io', tsuga: 'https://api.tsuga.com' };

const CREDENTIALS: Record<string, string> = { jenkins: 'API token', tsuga: 'Operation API key' };

const READS: Record<string, string> = {
  sentry: 'Solo para consultar: errores, sus eventos y versiones. Basta un token con event:read, project:read y org:read.',
  sonarqube: 'Solo para consultar: hallazgos del análisis, quality gate, cobertura y duplicación. Hace falta un token de usuario, no uno de análisis.',
  grafana: 'Solo para consultar: los paneles, con su consulta guardada, y las alertas. Basta el token de una cuenta de servicio con el rol Viewer.',
  tsuga:
    'Solo para consultar: logs, trazas, errores y métricas. Basta una operation API key con permiso de lectura en logs, traces, metrics, service, issue y documentation.',
  jenkins: 'Solo para consultar: builds, el final de su log y las pruebas que fallaron.',
};

interface Plan {
  workspace: { id: string; slug: string };
  body: Record<string, unknown>;
  fields: ToolFields;
  asksUser: boolean;
  credential: string;
  // What its repository gets of it, when the person said so.
  at: { repo: string; resource: string } | null;
}

type Workspace = Plan['workspace'] & { repos: string[] };

async function workspaceFor(db: Db, row: ChatAction): Promise<Workspace | null> {
  const found = await db
    .selectFrom('workspaces')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['workspaces.id', 'workspaces.slug'])
    .$if(isWorkspaceItem(row.item), (q) => q.where('workspaces.id', '=', workspaceIdOf(row.item)))
    .$if(!isWorkspaceItem(row.item), (q) => q.where('projects.repo', '=', row.repo))
    .executeTakeFirst();
  if (!found) return null;
  const repos = await db.selectFrom('projects').select('repo').where('workspace_id', '=', found.id).orderBy('repo').execute();

  return { ...found, repos: repos.map((r) => r.repo) };
}

// Its project or job, of a repository of the workspace.
function placeOf(row: ChatAction, kind: string, workspace: Workspace): Plan['at'] | { why: string } {
  const given = typeof row.input.resource === 'string' ? row.input.resource.replace(/^\/+|\/+$/g, '') : '';
  const resource = KINDS[kind as keyof typeof KINDS]?.resource;
  if (!given || !resource) return null;

  const own = isWorkspaceItem(row.item) ? (workspace.repos.length === 1 ? workspace.repos[0] : undefined) : row.repo;
  const repo = typeof row.input.repo === 'string' ? row.input.repo : own;
  // tone: keep, answers to the agent.
  if (!repo || !workspace.repos.includes(repo)) return { why: `Falta \`repo\`, de cuál es \`resource\`: uno de ${workspace.repos.join(', ')}.` };
  if (!resource.valid(given))
    return {
      why: `«${given}» no sirve como \`resource\`. En Sentry va como organización/proyecto; en SonarQube, la clave del proyecto; en Tsuga, el nombre del servicio; en Jenkins, con las carpetas del job. En Grafana no lo pongas: se elige en su página.`,
    };

  return { repo, resource: given };
}

async function plan(db: Db, row: ChatAction, person: Person): Promise<Plan | { why: string }> {
  const workspace = await workspaceFor(db, row);
  if (!workspace) return { why: 'Ese workspace ya no está.' };
  const allowed = isWorkspaceItem(row.item)
    ? (await workspaceActionsOf(db, workspace.id, person.access)).some((a) => a.id === TOOL_CONNECT)
    : can(person.access, row.repo, 'acciones');
  if (!allowed) return { why: NO_PERMISSION };
  if (!config.connectionsKey) return { why: 'Falta RONIN_CONNECTIONS_KEY en la instalación: sin ella no se puede guardar una credencial.' };

  const { resource: _, repo: __, ...given } = row.input;
  const kind = String(given.kind);
  const body = { ...given, ...(URLS[kind] && !given.url ? { url: URLS[kind] } : {}) };
  const basic = kind === 'jenkins' || (kind === 'api' && given.auth === 'basic');
  const asksUser = basic && !given.user;
  try {
    const fields = fieldsOf(body);
    const auth = authOf(fields.kind, asksUser ? { ...body, user: 'pendiente' } : body);
    const at = placeOf(row, kind, workspace);
    if (at && 'why' in at) return at;

    // Another one of an API may be another service of theirs; of a known one, it's the one there is.
    const same = await db
      .selectFrom('workspace_tools')
      .select('name')
      .where('workspace_id', '=', workspace.id)
      .where((eb) => (fields.kind === 'api' ? eb('name', '=', fields.name) : eb('kind', '=', fields.kind)))
      .executeTakeFirst();
    if (same) return { why: `${same.name} ya está conectada a este workspace. Se cambia en Ajustes → Workspaces → Herramientas.` };

    const credential = auth.type === 'header' ? auth.header : (CREDENTIALS[kind] ?? 'Token');

    return { workspace, body, fields, asksUser, credential, at };
  } catch (error) {
    if (error instanceof DomainError) return { why: error.message };
    throw error;
  }
}

export async function toolCard(db: Db, row: ChatAction, person: Person): Promise<{ card: ChatActionCard } | { why: string }> {
  const planned = await plan(db, row, person);
  if ('why' in planned) return planned;

  const { fields, at, body } = planned;
  const user = typeof body.user === 'string' ? `, con el usuario ${body.user}` : '';
  const reads = READS[fields.kind] ?? `Solo para consultar: ${fields.paths.join(', ')}.`;

  return {
    card: {
      title: `Conectar ${fields.name}`,
      button: 'Conectar',
      asks: { credential: planned.credential, user: planned.asksUser },
      notes: [
        `La credencial se usa en ${fields.baseUrl}${user}. Se guarda cifrada y no pasa por el chat.`,
        reads,
        ...(fields.purpose ? [`Para qué sirve: ${fields.purpose}`] : []),
        ...(at ? [`En ${at.repo}, el agente mira primero ${at.resource}.`] : []),
        'La puede consultar todo el workspace. Se cambia en su página.',
      ],
    },
  };
}

// With what an administrator typed: answers before it's kept, or says why not.
export async function runToolConnect(db: Db, row: ChatAction, person: Person, typed: Typed, get: ToolGet = toolGet): Promise<Record<string, unknown>> {
  const planned = await plan(db, row, person);
  if ('why' in planned) throw new DomainError(planned.why, { status: 409 });

  const { workspace, body, fields, asksUser, at } = planned;
  const login = person.session.login;
  const made = await connectTool(login, workspace.slug, { ...body, ...(asksUser ? { user: typed.user } : {}), credential: typed.credential }, get);
  const tool = { workspace: workspace.slug, slug: made.slug, name: fields.name };
  if (!at) return { tool, said: 'Conectada.' };

  // One the credential doesn't see is chosen in its page: the tool stays connected.
  if (!made.options.includes(at.resource)) return { tool, said: `Conectada, pero no aparece ${at.resource}: se elige en su página.` };
  await setToolRepos(login, workspace.slug, made.id, { repos: [at] });

  return { tool, said: 'Conectada.' };
}
