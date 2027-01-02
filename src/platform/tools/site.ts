import { grafana } from './grafana.js';
import type { ToolAuth, ToolKind, ToolKindId } from './kind.js';
import { jenkins } from './jenkins.js';
import type { ToolAnswer, ToolGet, ToolRequest } from './request.js';
import { sentry } from './sentry.js';
import { sonarqube } from './sonarqube.js';
import { tsuga } from './tsuga.js';

// A tool's server, asked with its credential (#1670). Nobody else builds its
// headers, and nothing of them goes back to who asked.

// «Otra» has its paths and no more: it isn't here.
export const KINDS: Partial<Record<ToolKindId, ToolKind>> = { sentry, sonarqube, grafana, tsuga, jenkins };

export interface ToolSite {
  baseUrl: string;
  auth: ToolAuth;
  credential: string;
}

function headersOf({ auth, credential }: ToolSite): Record<string, string> {
  if (auth.type === 'basic') return { authorization: `Basic ${Buffer.from(`${auth.user}:${credential}`).toString('base64')}` };
  if (auth.type === 'header') return { [auth.header]: credential };

  return { authorization: `Bearer ${credential}` };
}

export const askSite = (site: ToolSite, path: string, get: ToolGet, more: Pick<ToolRequest, 'tail' | 'body'> = {}): Promise<ToolAnswer> =>
  get({ url: `${site.baseUrl}${path}`, headers: { accept: 'application/json, text/plain;q=0.9, */*;q=0.5', ...headersOf(site) }, ...more });

export type ToolProblem = 'credential' | 'forbidden' | 'missing' | 'redirect' | 'other';

// Why an answer is no use, or null when it is.
export function problemOf({ status }: ToolAnswer): ToolProblem | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return 'credential';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'missing';
  if (status >= 300 && status < 400) return 'redirect';

  return 'other';
}
