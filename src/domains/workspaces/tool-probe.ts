import { ToolRequestError, type ToolAnswer, type ToolGet } from '@platform/tools/request.js';
import { askSite, KINDS, problemOf, type ToolSite } from '@platform/tools/site.js';
import { SettingsError } from './settings.js';
import type { ToolFields } from './tool-fields.js';

// A first read of a tool (#1670), before its credential is kept or when it's
// tried again: what's wrong, in words, or what there is to choose in it.

const refuse = (message: string, details: Record<string, unknown> = {}) => new SettingsError(message, { status: 409, details });

async function ask(site: ToolSite, path: string, get: ToolGet, body?: object): Promise<ToolAnswer> {
  const answer = await askSite(site, path, get, body ? { body } : {}).catch((error: unknown) => {
    if (!(error instanceof ToolRequestError)) throw error;
    if (error.reason === 'blocked') throw refuse('Esa dirección es de la propia instalación, y no se puede conectar.');
    throw refuse('No responde en esa URL. Hay que revisarla, y que la instalación pueda llegar a ese servidor.');
  });
  const problem = problemOf(answer);
  if (problem === 'credential') throw refuse('No acepta la credencial. Hay que revisarla y volver a intentarlo.', { refused: true });
  if (problem === 'redirect') throw refuse('Esa URL manda a otra dirección. Hay que poner la definitiva.');

  return answer;
}

export async function probeTool({ kind, paths }: Pick<ToolFields, 'kind' | 'paths'>, site: ToolSite, get: ToolGet): Promise<string[]> {
  const known = KINDS[kind];
  if (!known) {
    // Of any other API, the first path that can be asked as it is; its answer isn't ronin's to judge, but for who signs in.
    const answer = await ask(site, paths.find((path) => !path.includes('*')) ?? '/', get);
    if (answer.status >= 500) throw refuse(`El servidor responde con un error ${answer.status}.`);

    return [];
  }

  return known.probe(async (path, body) => {
    const answer = await ask(site, path, get, body);
    const problem = problemOf(answer);
    if (problem === 'forbidden') throw refuse('La credencial no tiene los permisos de lectura que hacen falta.');
    if (problem === 'missing') throw refuse('En esa URL no está el servicio. Hay que revisarla.');
    if (problem) throw refuse(`El servidor responde con un error ${answer.status}.`);
    try {
      return JSON.parse(answer.text) as unknown;
    } catch {
      throw refuse('En esa URL no responde el servicio, sino una página. Hay que revisarla.');
    }
  });
}
