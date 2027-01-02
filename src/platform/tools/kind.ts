import type { IncomingHttpHeaders } from 'node:http';
import { ActionRefused } from '../actions/refused.js';

// What ronin knows of a tool (#1670): how it's asked, what an agent may read
// of it and how that's said to the agent. The agent writes short paths of its
// own (`/issues/12`), and the tool says which one of its API each is: inside
// one of its resources (a project, a job) and nowhere else.

// Who may ask: the whole workspace, whatever the credential sees, or each one
// only what its repositories have of it.
export type ToolAccess = 'workspace' | 'repos';

export type ToolKindId = 'sentry' | 'sonarqube' | 'grafana' | 'tsuga' | 'jenkins' | 'api';

export type ToolAuth = { type: 'bearer' } | { type: 'basic'; user: string } | { type: 'header'; header: string };

export interface ToolRead {
  // From the tool's URL on, with its query.
  path: string;
  // Only the end of a text, in characters.
  tail?: number;
  // Something to read first that says it's the resource's: an error is asked by its number alone.
  only?: { path: string; passes: (json: unknown) => boolean };
  // Sent as a POST, for a service that only takes its queries that way. The
  // tool writes it, for one of its reads: the agent never says what's sent.
  body?: object;
  // Another read, made of this one's answer. What goes to the agent is that one's.
  then?: (json: unknown) => Omit<ToolRead, 'then' | 'only'>;
  // What of the answer goes to the agent.
  shape?: (json: unknown, headers: IncomingHttpHeaders) => unknown;
}

export interface AskedPath {
  parts: string[];
  query: URLSearchParams;
}

export type ToolJson = (path: string, body?: object) => Promise<unknown>;

export interface ToolKind {
  id: ToolKindId;
  // What a repository chooses of it, if anything: checked as it's kept.
  resource: { valid: (given: string) => boolean } | null;
  // For the agent: what it may ask.
  guide: string;
  // A first read, with the credential just typed: the resources there are to choose.
  probe: (json: ToolJson) => Promise<string[]>;
  read: (resource: string, asked: AskedPath) => ToolRead;
}

// tone: keep, an answer to the agent.
const SHAPE = 'la ruta empieza con / y va sin «..» ni partes vacías';

const climbs = (part: string) => part.split(/[/\\]/).some((piece) => piece === '' || piece === '.' || piece === '..');

// A path split: each part is written again as it goes out, so none climbs out of its place.
export function askedPath(given: string): AskedPath {
  const [path = '', ...query] = given.trim().split('?');
  if (!path.startsWith('/') || path.includes('#')) throw new ActionRefused(SHAPE);

  const inside = path.slice(1).replace(/\/$/, '');
  const parts = inside ? inside.split('/').map(decoded) : [];
  if (parts.some((part) => climbs(part) || /[\u0000-\u001f\u007f]/.test(part))) throw new ActionRefused(SHAPE);

  return { parts, query: new URLSearchParams(query.join('?')) };
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new ActionRefused(SHAPE);
  }
}

// The query with only what's known, for one that changes the resource not to pass.
export function queryOf(query: URLSearchParams, known: readonly string[]): string {
  const other = [...query.keys()].find((key) => !known.includes(key));
  // tone: keep, an answer to the agent.
  if (other !== undefined) throw new ActionRefused(`"${other}" no se puede usar aquí: solo ${known.join(', ')}`);
  const text = query.toString();

  return text ? `?${text}` : '';
}

// tone: keep, an answer to the agent. What's in another resource isn't told apart.
export const NOT_THERE = 'no existe, o no es del recurso que se consultó';

export const unknownPath = (guide: string) =>
  // tone: keep, an answer to the agent.
  new ActionRefused(`esa ruta no se puede consultar. ${guide}`);
