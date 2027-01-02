import { ActionRefused } from '../actions/refused.js';
import { log } from '../logger.js';
import { maskCredentials } from '../mask-credentials.js';
import { readApi } from './api.js';
import { askedPath, NOT_THERE, type ToolRead } from './kind.js';
import { toolGet, ToolRequestError, type ToolAnswer, type ToolGet } from './request.js';
import { askSite, KINDS, problemOf, type ToolSite } from './site.js';
import { noteAnswer, noteUse, openTool, toolsOf, type RepoTool } from './store.js';

// `ronin-act tool` (#1670): what an agent reads of its workspace's tools.
// It gives a name and a path, and the resource when it isn't its repository's;
// ronin finds the tool and its credential, asks, and gives back the answer
// without credentials. With `access: 'repos'`, only the resources of the
// repositories that whoever asks sees.

const MAX_JSON = 600_000;
const MAX_TEXT = 200_000;
const MAX_RESOURCES = 500;

export interface ToolAsk {
  tool?: string;
  path?: string;
  resource?: string;
}

export interface ToolAsker {
  // Those it may ask about, and the one of its folder.
  repos: readonly string[];
  at: string;
  login: string | null;
  item: string | null;
  // ronin's own look, every few minutes (#961): it isn't noted among the tool's uses.
  quiet?: true;
}

export async function useTool(asked: ToolAsk & { repo?: string }, who: ToolAsker, get: ToolGet = toolGet): Promise<object> {
  const named = asked.repo?.toLowerCase();
  const repos = named ? who.repos.filter((repo) => repo.toLowerCase() === named) : who.repos;
  // tone: keep, an answer to the agent.
  if (named && !repos.length) throw new ActionRefused(`${asked.repo} no está entre los repositorios que se pueden leer desde aquí`);

  const tools = await toolsOf(repos);
  if (!asked.tool) return { tools: listed(tools) };

  const rows = pick(tools, asked.tool, named ? repos[0]! : who.at);
  const tool = rows[0]!;
  if (!asked.path && !KINDS[tool.kind])
    // tone: keep, an answer to the agent.
    throw new ActionRefused("falta la ruta: ronin-act tool <nombre> '<ruta>'");

  const note = async (error: string | null) => {
    if (who.quiet) return;
    await noteUse({
      toolId: tool.id,
      repo: tool.repo,
      login: who.login,
      item: who.item,
      path: [asked.resource, asked.path ?? '/'].filter(Boolean).join(' '),
      error,
    }).catch((cause: unknown) => log.error(`no se pudo anotar el uso de ${tool.name}`, cause));
  };
  try {
    const answer = asked.path ? { raw: await readTool(tool, resourceOf(rows, asked.resource), asked.path, get) } : { resources: await resourcesOf(rows, get) };
    await note(null);

    return answer;
  } catch (error) {
    await note((error as Error).message);
    throw error;
  }
}

// Each once, with what it is of each repository.
function listed(rows: RepoTool[]): object[] {
  const ids = [...new Set(rows.map((row) => row.id))];

  return ids.map((id) => {
    const of = rows.filter((row) => row.id === id);
    const tool = of[0]!;
    const kind = KINDS[tool.kind];

    return {
      name: tool.slug,
      repos: of.map(({ repo, resource }) => ({ repo, ...(resource ? { resource } : {}) })),
      // tone: keep, answers to the agent.
      ...(kind
        ? {
            resources:
              tool.access === 'workspace'
                ? `Puedes consultar cualquiera con --resource, también los de otro repositorio; \`ronin-act tool ${tool.slug}\` los lista.`
                : 'Solo los de estos repositorios.',
          }
        : {}),
      ...(tool.paused ? { paused: 'un administrador la pausó: no se puede consultar' } : {}),
      ...(tool.purpose ? { purpose: tool.purpose } : {}),
      guide: kind?.guide ?? `Rutas: ${tool.paths.join(', ')}. \`*\` es una parte cualquiera, y \`**\`, lo que siga.`,
    };
  });
}

// The tool by its name, in each repository that has it, the one of its folder
// first. Two workspaces may each have one of that name.
function pick(tools: RepoTool[], slug: string, at: string): RepoTool[] {
  const same = tools.filter((tool) => tool.slug === slug.toLowerCase()).sort((a, b) => Number(b.repo === at) - Number(a.repo === at));
  const first = same[0];
  // tone: keep, answers to the agent.
  if (!first)
    throw new ActionRefused(
      `no hay una herramienta "${slug}" aquí. ${tools.length ? `Hay: ${[...new Set(tools.map((t) => t.slug))].join(', ')}` : 'No hay ninguna'}`,
    );
  if (first.repo !== at && same.some((tool) => tool.id !== first.id))
    throw new ActionRefused(`hay más de una "${slug}", en ${same.map((t) => t.repo).join(', ')}: di en cuál con --repo`);
  if (first.paused) throw new ActionRefused(`${first.name} está en pausa: la reanuda un administrador`);

  return same.filter((tool) => tool.id === first.id);
}

// What's asked of: the one named, or the folder's repository's.
function resourceOf(rows: RepoTool[], named: string | undefined): string {
  const tool = rows[0]!;
  const kind = KINDS[tool.kind];
  // tone: keep, answers to the agent.
  if (!kind) {
    if (named) throw new ActionRefused(`${tool.name} no lleva --resource: se consulta solo por sus rutas`);

    return '';
  }

  const ours = [...new Set(rows.map((row) => row.resource).filter(Boolean))];
  if (named) {
    if (tool.access === 'repos' && !ours.includes(named))
      throw new ActionRefused(`"${named}" no es de un repositorio que se pueda leer desde aquí. Hay: ${ours.join(', ')}`);
    if (!kind.resource?.valid(named)) throw new ActionRefused(`"${named}" no sirve: \`ronin-act tool ${tool.slug}\` lista los que hay`);

    return named;
  }
  const found = tool.resource || (ours.length === 1 ? ours[0]! : '');
  if (!found) throw new ActionRefused(`di de cuál con --resource: \`ronin-act tool ${tool.slug}\` lista los que hay`);

  return found;
}

// Those there are to ask of: all the credential sees, or its repositories'.
async function resourcesOf(rows: RepoTool[], get: ToolGet): Promise<string[]> {
  const tool = rows[0]!;
  if (tool.access === 'repos') return [...new Set(rows.map((row) => row.resource).filter(Boolean))];

  const site = siteOf(tool);
  const found = await KINDS[tool.kind]!.probe(async (path, body) => jsonOf((await ask(tool, site, path, get, { body })).text));

  return found.slice(0, MAX_RESOURCES);
}

function siteOf(tool: RepoTool): ToolSite {
  const credential = openTool(tool.id, tool.sealed);
  // tone: keep, an answer to the agent.
  if (credential === null) throw new ActionRefused(`la credencial de ${tool.name} no se puede abrir: un administrador tiene que volver a ponerla`);

  return { baseUrl: tool.baseUrl, auth: tool.auth, credential };
}

async function readTool(tool: RepoTool, resource: string, path: string, get: ToolGet): Promise<string> {
  const asked = askedPath(path);
  const kind = KINDS[tool.kind];
  let plan: ToolRead = kind ? kind.read(resource, asked) : readApi(tool.paths, asked);
  const site = siteOf(tool);
  const { credential } = site;
  if (plan.only) {
    const first = await ask(tool, site, plan.only.path, get);
    // As one that isn't there: what's in another project isn't told.
    if (!plan.only.passes(jsonOf(first.text))) throw new ActionRefused(NOT_THERE);
  }
  if (plan.then) plan = plan.then(jsonOf((await ask(tool, site, plan.path, get)).text));
  const answer = await ask(tool, site, plan.path, get, plan);
  const json = plan.tail ? undefined : jsonOf(answer.text);
  if (json === undefined) return textOf(answer.text, credential, plan.tail);

  const shaped = plan.shape ? plan.shape(json, answer.headers) : json;
  const text = JSON.stringify(maskedJson(shaped, credential), null, 1);
  // Cut, it wouldn't be JSON any more.
  // tone: keep, an answer to the agent.
  if (text.length > MAX_JSON) throw new ActionRefused('la respuesta es demasiado grande: pide menos elementos');

  return text;
}

async function ask(tool: RepoTool, site: ToolSite, path: string, get: ToolGet, { tail, body }: Pick<ToolRead, 'tail' | 'body'> = {}): Promise<ToolAnswer> {
  const answer = await askSite(site, path, get, { ...(tail ? { tail } : {}), ...(body ? { body } : {}) }).catch((error: unknown) => {
    if (error instanceof ToolRequestError) throw new ActionRefused(`${tool.name}: ${error.message}`);
    throw error;
  });
  const problem = problemOf(answer);
  if (problem === 'credential' || !problem) await noteAnswer(tool.id, problem === 'credential');
  // tone: keep, answers to the agent.
  if (problem === 'credential') throw new ActionRefused(`${tool.name} no acepta la credencial: un administrador tiene que cambiarla. No lo intentes de nuevo`);
  if (problem === 'forbidden') throw new ActionRefused(`la credencial de ${tool.name} no tiene permiso para leer eso`);
  if (problem === 'missing') throw new ActionRefused(NOT_THERE);
  if (problem === 'redirect') throw new ActionRefused(`${tool.name} manda a otra dirección, y no se sigue: un administrador tiene que revisar su URL`);
  if (problem) throw new ActionRefused(`${tool.name} respondió con un error ${answer.status}${saidOf(answer.text, site.credential)}`);

  return answer;
}

const MAX_SAID = 300;

// What the service says went wrong: a value it doesn't take, a query that fails.
function saidOf(text: string, credential: string): string {
  const json = (jsonOf(text) ?? {}) as {
    message?: unknown;
    errors?: Array<{ msg?: unknown }>;
    error?: { message?: unknown };
    results?: Record<string, { error?: unknown }>;
  };
  const said = [json.message, json.errors?.[0]?.msg, json.error?.message, ...Object.values(json.results ?? {}).map((one) => one?.error)].find(
    (one) => typeof one === 'string',
  );

  return typeof said === 'string' && said ? `: ${masked(said, credential).slice(0, MAX_SAID)}` : '';
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const masked = (text: string, credential: string) => maskCredentials(text.split(credential).join('[oculto]'));

function textOf(text: string, credential: string, tail?: number): string {
  const shown = masked(text, credential);
  // tone: keep, answers to the agent.
  // Without its first line, which may be half of one.
  if (tail) return text.length >= tail ? `[…principio recortado]\n${shown.slice(shown.indexOf('\n') + 1)}` : shown;

  return shown.length > MAX_TEXT ? `${shown.slice(0, MAX_TEXT)}\n[…recortado]` : shown;
}

const SECRET_KEY = /^(authorization|cookies?|set-cookie|.*(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key))$/i;

// Value by value, for it to stay JSON.
function maskedJson(value: unknown, credential: string): unknown {
  if (typeof value === 'string') return masked(value, credential);
  if (Array.isArray(value)) return value.map((one) => maskedJson(one, credential));
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, SECRET_KEY.test(key) && typeof inner === 'string' && inner ? '[oculto]' : maskedJson(inner, credential)]),
  );
}
