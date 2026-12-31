import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { RawFormat } from '@platform/integrations/contract/code-content.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { ActionRefused } from './catalog.js';
import { githubPath } from './github-path.js';

// `ronin-act github GET /repos/…` (#1652): GitHub's API as an agent asks for
// it, with the connection's credential, which it never gets. Which
// repositories is who serves it's to say (`seen`); what of them, github-path.ts's.

const MAX_JSON = 1_500_000;
const MAX_TEXT = 1_000_000;
// The end of a log is where a failure says why; whole, with `--as raw`.
const LOG_TAIL = 20_000;

// What nobody reads and fills most of an answer: where else the API has each thing.
const NOISE = /^(?:url|node_id|_links|gravatar_id|.*_url)$/;
const KEPT = new Set(['html_url']);

function slim(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(slim);
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(Object.entries(value).flatMap(([key, inner]) => (NOISE.test(key) && !KEPT.has(key) ? [] : [[key, slim(inner)]])));
}

export interface GithubAsk {
  path: string;
  as: RawFormat;
}

// `seen`: the repository's own name when it's one of those it may read, or null.
export async function readGithub({ path, as }: GithubAsk, seen: (repo: string) => Promise<string | null>): Promise<{ raw: string }> {
  const asked = githubPath(path);
  const repo = await seen(asked.repo);
  // tone: keep, an answer to the agent.
  if (!repo) throw new ActionRefused(`${asked.repo} no está entre los repositorios que se pueden leer desde aquí`);

  const { code, project, integration } = await codeOf(repo);
  // tone: keep, an answer to the agent.
  if (!code.readRaw) throw new ActionRefused(`el código de ${repo} está en ${integration}, que no se lee así`);

  const format = asked.log ? 'raw' : as;
  const text = await code.readRaw(project, asked.rest, format).catch((error: unknown) => {
    // What GitHub says of what was asked, not of ronin's connection.
    if (error instanceof IntegrationError && ['not_found', 'invalid', 'forbidden', 'unsupported'].includes(error.code)) throw new ActionRefused(error.message);
    throw error;
  });
  if (format !== 'json') {
    const shown = asked.log ? maskCredentials(text) : text;
    const max = asked.log && as !== 'raw' ? LOG_TAIL : MAX_TEXT;
    // tone: keep, an answer to the agent.
    if (shown.length > max) return { raw: asked.log ? `[…principio recortado]\n${shown.slice(-max)}` : `${shown.slice(0, max)}\n[…recortado]` };

    return { raw: shown };
  }

  const json = JSON.stringify(slim(JSON.parse(text)), null, 1);
  // Cut, it wouldn't be JSON any more.
  // tone: keep, an answer to the agent.
  if (json.length > MAX_JSON) throw new ActionRefused('la respuesta es demasiado grande: pídela por páginas, con ?per_page=30&page=1');

  return { raw: json };
}
