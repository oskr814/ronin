import { queryOf, unknownPath, type ToolKind, type ToolRead } from './kind.js';

// Sentry (#1670): the errors of one project, their events and its releases.
// The resource is `organization/project`, as in its addresses. Who the error
// happened to isn't read: not the user, nor what their request carried.

const SLUG = /^[a-z0-9_-]+$/i;
const API = '/api/0';
const MAX_ORGS = 10;

// tone: keep, the agent reads it.
const GUIDE = [
  'Rutas: `/issues?query=is:unresolved&statsPeriod=14d` (los errores; también `sort`, `environment`, `limit` y `cursor`, que sale en `next`),',
  '`/issues/<id>` (uno, con cuántas veces pasó y su primera y última versión), `/issues/<id>/events`, `/issues/<id>/events/latest` (el último, con su stack trace),',
  '`/issues/<id>/tags/<etiqueta>` (cómo se reparte: release, browser, url), `/releases` y `/releases/<versión>/commits`.',
  'El `<id>` es el número del error, no su clave.',
].join(' ');

const LIST = ['query', 'statsPeriod', 'sort', 'environment', 'limit', 'cursor', 'start', 'end'];

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

// Its next page, which Sentry says in a header.
function paged(json: unknown, link: string | string[] | undefined): unknown {
  const next = [link ?? '']
    .flat()
    .join(',')
    .split(/,\s*(?=<)/)
    .find((part) => /rel="next"/.test(part) && /results="true"/.test(part));
  const cursor = next && /cursor="([^"]+)"/.exec(next)?.[1];

  return { items: withoutPeople(json), ...(cursor ? { next: cursor } : {}) };
}

const PERSON = new Set(['user', 'sdkUser', 'userReport', 'geo', 'assignedTo', 'authors', 'author', 'lastCommit', 'owner']);

// Out of an event or an error, whoever it happened to, and their request but for its address.
function withoutPeople(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((one) => !(isJson(one) && typeof one.key === 'string' && /^user\b/.test(one.key))).map(withoutPeople);
  if (!isJson(value)) return value;
  if (value.type === 'request' && isJson(value.data)) {
    const { method, url } = value.data;

    return { type: 'request', data: { method, url: typeof url === 'string' ? url.split('?')[0] : null } };
  }

  return Object.fromEntries(Object.entries(value).flatMap(([key, inner]) => (PERSON.has(key) ? [] : [[key, withoutPeople(inner)]])));
}

function read(resource: string, { parts, query }: { parts: string[]; query: URLSearchParams }): ToolRead {
  const [org = '', project = ''] = resource.split('/');
  const ofProject = `${API}/projects/${org}/${project}`;
  const [what, id, inside, which, ...rest] = parts;
  const shape = withoutPeople;
  if (rest.length) throw unknownPath(GUIDE);

  if (what === 'issues' && id === undefined)
    return { path: `${ofProject}/issues/${queryOf(query, LIST)}`, shape: (json, headers) => paged(json, headers.link) };

  if (what === 'issues' && /^\d+$/.test(id ?? '')) {
    const one = `${API}/organizations/${org}/issues/${id}/`;
    // Any project of the organization answers by its number: only this one's.
    const only = { path: one, passes: (json: unknown) => isJson(json) && isJson(json.project) && json.project.slug === project };
    if (inside === undefined) return { path: `${one}${queryOf(query, [])}`, only, shape };
    if (inside === 'events' && which === undefined)
      return {
        path: `${one}events/${queryOf(query, ['cursor', 'statsPeriod', 'environment', 'full'])}`,
        only,
        shape: (json, headers) => paged(json, headers.link),
      };
    if (inside === 'events' && /^(latest|oldest|recommended|[0-9a-f]{32})$/.test(which ?? ''))
      return { path: `${one}events/${which}/${queryOf(query, ['environment'])}`, only, shape };
    if (inside === 'tags' && which !== undefined && /^[\w.:-]+$/.test(which) && !/^user\b/.test(which))
      return { path: `${one}tags/${encodeURIComponent(which)}/${queryOf(query, ['environment'])}`, only, shape };
  }

  if (what === 'releases' && id === undefined)
    return { path: `${ofProject}/releases/${queryOf(query, ['query', 'cursor'])}`, shape: (json, headers) => paged(json, headers.link) };
  if (what === 'releases' && id !== undefined && inside === 'commits' && which === undefined)
    return {
      path: `${ofProject}/releases/${encodeURIComponent(id)}/commits/${queryOf(query, ['cursor'])}`,
      shape: (json, headers) => paged(json, headers.link),
    };

  throw unknownPath(GUIDE);
}

export const sentry: ToolKind = {
  id: 'sentry',
  resource: { valid: (given) => given.split('/').length === 2 && given.split('/').every((part) => SLUG.test(part)) },
  guide: GUIDE,
  probe: async (json) => {
    const orgs = slugs(await json(`${API}/organizations/`)).slice(0, MAX_ORGS);
    const each = await Promise.all(orgs.map(async (org) => slugs(await json(`${API}/organizations/${org}/projects/`)).map((project) => `${org}/${project}`)));

    return each.flat().sort();
  },
  read,
};

const slugs = (json: unknown): string[] =>
  Array.isArray(json) ? json.flatMap((one) => (isJson(one) && typeof one.slug === 'string' && SLUG.test(one.slug) ? [one.slug] : [])) : [];
