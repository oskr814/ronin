import { ActionRefused } from '../actions/refused.js';
import { log } from '../logger.js';
import { maskCredentials } from '../mask-credentials.js';
import { readApi } from './api.js';
import { askedPath, type ToolRead } from './kind.js';
import { toolGet, ToolRequestError, type ToolAnswer, type ToolGet } from './request.js';
import { askSite, KINDS, problemOf, type ToolSite } from './site.js';
import { noteAnswer, noteUse, openTool, toolsOf, type RepoTool } from './store.js';

// `ronin-act tool` (#1670): what an agent reads of its repository's tools.
// It gives a name and a path; ronin finds the tool, its resource and its
// credential, asks, and gives back the answer without credentials.

const MAX_JSON = 600_000;
const MAX_TEXT = 200_000;

export interface ToolAsk {
  tool?: string;
  path?: string;
}

export interface ToolAsker {
  // Those it may ask about, and the one of its folder.
  repos: readonly string[];
  at: string;
  login: string | null;
  item: string | null;
}

export async function useTool(asked: ToolAsk & { repo?: string }, who: ToolAsker, get: ToolGet = toolGet): Promise<object> {
  const named = asked.repo?.toLowerCase();
  const repos = named ? who.repos.filter((repo) => repo.toLowerCase() === named) : who.repos;
  // tone: keep, an answer to the agent.
  if (named && !repos.length) throw new ActionRefused(`${asked.repo} no está entre los repositorios que se pueden leer desde aquí`);

  const tools = await toolsOf(repos);
  if (!asked.tool) return { tools: tools.map(listed) };
  // tone: keep, an answer to the agent.
  if (!asked.path) throw new ActionRefused("falta la ruta: ronin-act tool <nombre> '<ruta>'");

  const tool = pick(tools, asked.tool, named ? repos[0]! : who.at);
  const note = (error: string | null) =>
    noteUse({ toolId: tool.id, repo: tool.repo, login: who.login, item: who.item, path: asked.path!, error }).catch((cause: unknown) =>
      log.error(`no se pudo anotar el uso de ${tool.name}`, cause),
    );
  try {
    const raw = await readTool(tool, asked.path, get);
    await note(null);

    return { raw };
  } catch (error) {
    await note((error as Error).message);
    throw error;
  }
}

const listed = (tool: RepoTool) => ({
  name: tool.slug,
  repo: tool.repo,
  ...(tool.resource ? { resource: tool.resource } : {}),
  // tone: keep, an answer to the agent.
  ...(tool.paused ? { paused: 'un administrador la pausó: no se puede consultar' } : {}),
  ...(tool.purpose ? { purpose: tool.purpose } : {}),
  guide: KINDS[tool.kind]?.guide ?? `Rutas: ${tool.paths.join(', ')}. \`*\` es una parte cualquiera, y \`**\`, lo que siga.`,
});

// The one of its folder first; of another repository, only if it's the one there is.
function pick(tools: RepoTool[], slug: string, at: string): RepoTool {
  const same = tools.filter((tool) => tool.slug === slug.toLowerCase());
  const found = same.find((tool) => tool.repo === at) ?? (same.length === 1 ? same[0] : undefined);
  // tone: keep, answers to the agent.
  if (!found && same.length) throw new ActionRefused(`hay "${slug}" en ${same.map((t) => t.repo).join(', ')}: di en cuál con --repo`);
  if (!found)
    throw new ActionRefused(
      `no hay una herramienta "${slug}" aquí. ${tools.length ? `Hay: ${[...new Set(tools.map((t) => t.slug))].join(', ')}` : 'No hay ninguna'}`,
    );
  if (found.paused) throw new ActionRefused(`${found.name} está en pausa: la reanuda un administrador`);

  return found;
}

async function readTool(tool: RepoTool, path: string, get: ToolGet): Promise<string> {
  const asked = askedPath(path);
  const kind = KINDS[tool.kind];
  const plan: ToolRead = kind ? kind.read(tool.resource, asked) : readApi(tool.paths, asked);
  const credential = openTool(tool.id, tool.sealed);
  // tone: keep, an answer to the agent.
  if (credential === null) throw new ActionRefused(`la credencial de ${tool.name} no se puede abrir: un administrador tiene que volver a ponerla`);

  const site: ToolSite = { baseUrl: tool.baseUrl, auth: tool.auth, credential };
  if (plan.only) {
    const first = await ask(tool, site, plan.only.path, get);
    // As one that isn't there: what's in another project isn't told.
    if (!plan.only.passes(jsonOf(first.text))) throw new ActionRefused(NOT_THERE);
  }
  const answer = await ask(tool, site, plan.path, get, plan.tail);
  const json = plan.tail ? undefined : jsonOf(answer.text);
  if (json === undefined) return textOf(answer.text, credential, plan.tail);

  const shaped = plan.shape ? plan.shape(json, answer.headers) : json;
  const text = JSON.stringify(maskedJson(shaped, credential), null, 1);
  // Cut, it wouldn't be JSON any more.
  // tone: keep, an answer to the agent.
  if (text.length > MAX_JSON) throw new ActionRefused('la respuesta es demasiado grande: pide menos elementos');

  return text;
}

// tone: keep, an answer to the agent.
const NOT_THERE = 'no existe, o no es del recurso de este repositorio';

async function ask(tool: RepoTool, site: ToolSite, path: string, get: ToolGet, tail?: number): Promise<ToolAnswer> {
  const answer = await askSite(site, path, get, tail ? { tail } : {}).catch((error: unknown) => {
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
  if (problem) throw new ActionRefused(`${tool.name} respondió con un error ${answer.status}`);

  return answer;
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
