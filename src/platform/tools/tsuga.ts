import { ActionRefused } from '../actions/refused.js';
import { NOT_THERE, queryOf, unknownPath, type AskedPath, type ToolJson, type ToolKind, type ToolRead } from './kind.js';
import { millisOf, momentOf } from './time.js';

// Tsuga (#1671): the logs, traces, errors and numbers of one service. The
// resource is the service, with its cluster when the organization has several:
// `checkout@c-1`. Several reads go by POST: their body is written here.

const SERVICE = /^([\w./-]{1,200})(?:@([\w-]{1,100}))?$/;
const NAME = 'context.service.name';
const FIELD = /^[\w.\-/]{1,200}$/;
const DAY = 86_400_000;

// tone: keep, the agent reads it.
const GUIDE = [
  'Rutas: `/logs?query=level:ERROR` (sus logs), `/logs/patterns?query=level:ERROR` (los mensajes parecidos, juntos y contados), `/logs/patterns/new` (los errores que aparecieron en ese tiempo),',
  '`/issues` (sus excepciones agrupadas, con cuántas veces pasaron; también `search` y `state=open`), `/traces?query=status_code:error` (sus operaciones), `/traces/<trace_id>` (una traza, con lo suyo y el tiempo de los demás servicios),',
  '`/metrics?search=http` (qué métricas hay), `/series?source=metrics&aggregate=average&field=<métrica>` (un número en el tiempo; `source` es logs, traces o metrics; `aggregate` es count, unique-count, average, sum, min, max, p50, p95 o p99; también `groupBy` y `query`),',
  '`/service` (sus entornos, sus versiones y si alguna salió mal) y `/docs?search=query syntax` y `/docs/<ruta>` (la documentación de Tsuga, para escribir las consultas).',
  'Todas aceptan `from=now-1h` y `to=now`. En `query` van términos como `level:ERROR context.env:prod`, sin paréntesis; el servicio ya está puesto. En `/logs` y `/traces`, `limit` y `fields=message,context.env` acortan la respuesta: úsalos.',
].join(' ');

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const jsons = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);
const dataOf = (json: unknown): unknown => (isJson(json) ? json.data : null);
const listIn = (json: unknown, key: string): Json[] => {
  const data = dataOf(json);

  return jsons(isJson(data) ? data[key] : null);
};

// Written as a path in its own key, or nested.
function serviceOf(event: Json): unknown {
  const { context } = event;
  if (event[NAME] !== undefined) return event[NAME];
  if (!isJson(context)) return undefined;

  return isJson(context.service) ? context.service.name : context['service.name'];
}

interface At {
  service: string;
  cluster: string | undefined;
}

function at(resource: string): At {
  const [, service = '', cluster] = SERVICE.exec(resource) ?? [];

  return { service, cluster };
}

// Its service's and nothing else's: without parentheses, what's written can't close the ones put here.
function scoped(service: string, query: URLSearchParams): string {
  const given = (query.get('query') ?? '').trim();
  // tone: keep, an answer to the agent.
  if (/[()]/.test(given)) throw new ActionRefused('`query` va sin paréntesis');
  const own = `${NAME}:${service}`;
  if (!given || given === '*') return own;

  return /\bor\b|\|/i.test(given) ? `${own} AND (${given})` : `${own} ${given}`;
}

interface Times {
  from: number;
  to: number;
}

function timesOf(query: URLSearchParams): Times {
  const now = Date.now();
  const times = { from: millisOf(momentOf(query, 'from', 'now-1h'), now), to: millisOf(momentOf(query, 'to', 'now'), now) };
  // tone: keep, an answer to the agent.
  if (times.from >= times.to) throw new ActionRefused('`from` va antes que `to`');

  return times;
}

const seconds = ({ from, to }: Times) => ({ from: Math.floor(from / 1_000), to: Math.ceil(to / 1_000) });

function limitOf(query: URLSearchParams, otherwise: number): number {
  return Math.min(Math.max(Math.trunc(Number(query.get('limit'))) || otherwise, 1), 200);
}

function fieldOf(given: string): string {
  // tone: keep, an answer to the agent.
  if (!FIELD.test(given)) throw new ActionRefused(`"${given.slice(0, 80)}" no sirve como campo: va como context.env`);

  return given;
}

function pathOf(path: string, { cluster }: At, sent: Record<string, string | number | string[]> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...sent, ...(cluster ? { clusterId: cluster } : {}) }))
    for (const one of [value].flat()) query.append(key, String(one));
  const text = query.toString();

  return `${path}${text ? `?${text}` : ''}`;
}

const TIME = ['from', 'to'];
const when = (ms: unknown) => (typeof ms === 'number' ? new Date(ms).toISOString() : null);

// Logs or spans, each checked to be the service's.
function events(what: 'logs' | 'traces', where: At, query: URLSearchParams): ToolRead {
  queryOf(query, [...TIME, 'query', 'limit', 'fields']);
  const fields = (query.get('fields') ?? '').split(',').filter(Boolean).map(fieldOf);
  const sent = {
    ...seconds(timesOf(query)),
    query: scoped(where.service, query),
    maxResults: limitOf(query, 50),
    ...(fields.length ? { fields: [...new Set([NAME, ...fields])] } : {}),
  };

  return {
    path: pathOf(`/v1/${what}/search`, where, sent),
    shape: (json) =>
      listIn(json, what === 'logs' ? 'logs' : 'spans')
        .filter((one) => serviceOf(one) === where.service)
        .map(({ timestamp, duration_ns: _, ...one }) => ({ ...(timestamp === undefined ? {} : { at: when(timestamp) }), ...one })),
  };
}

function patterns(where: At, query: URLSearchParams): ToolRead {
  queryOf(query, [...TIME, 'query']);

  return {
    path: pathOf('/v1/logs/patterns', where, { ...seconds(timesOf(query)), query: scoped(where.service, query) }),
    shape: (json) =>
      listIn(json, 'patterns')
        .filter(({ groups }) => jsons(groups).every((group) => group.key !== NAME || group.value === where.service))
        .map(({ pattern, size, groups }) => ({ pattern, times: size, ...Object.fromEntries(jsons(groups).map((group) => [String(group.key), group.value])) })),
  };
}

function newPatterns(where: At, query: URLSearchParams): ToolRead {
  queryOf(query, TIME);

  return {
    path: pathOf('/v1/logs/patterns/new', where, { ...seconds(timesOf(query)), service: where.service }),
    shape: (json) =>
      listIn(json, 'newErrorPatterns')
        .filter((one) => one.service === where.service)
        .map(({ exampleLog, env, firstSeen, lastSeen }) => ({
          example: isJson(exampleLog) ? exampleLog.message : null,
          env,
          firstSeen: when(Number(firstSeen) * 1_000),
          lastSeen: when(Number(lastSeen) * 1_000),
        })),
  };
}

// The whole trace comes back: of the other services, only how long they took.
function trace(where: At, id: string, query: URLSearchParams): ToolRead {
  queryOf(query, TIME);
  const wide = new URLSearchParams(query);
  if (!wide.has('from')) wide.set('from', 'now-7d');

  return {
    path: pathOf('/v1/traces/summarize', where, { ...seconds(timesOf(wide)), traceId: id }),
    shape: (json) => {
      const spans = listIn(json, 'spans');
      const own = spans.filter((span) => serviceOf(span) === where.service);
      if (!own.length) throw new ActionRefused(NOT_THERE);

      return {
        spans: own.map(({ resource_attributes: _, duration_ns: __, ...span }) => span),
        others: spans.filter((span) => serviceOf(span) !== where.service).map((span) => ({ service: serviceOf(span) ?? null, duration: span.duration })),
      };
    },
  };
}

const STATES = ['open', 'in_review', 'resolved', 'ignored'];

function issues(where: At, query: URLSearchParams): ToolRead {
  queryOf(query, [...TIME, 'search', 'state', 'limit']);
  const [search, state] = [query.get('search'), query.get('state')];
  // tone: keep, an answer to the agent.
  if (state !== null && !STATES.includes(state)) throw new ActionRefused(`\`state\` es uno de ${STATES.join(', ')}`);
  const wide = new URLSearchParams(query);
  if (!wide.has('from')) wide.set('from', 'now-1d');

  return {
    path: '/v1/issues/query',
    body: {
      ...seconds(timesOf(wide)),
      ...(where.cluster ? { clusterId: where.cluster } : {}),
      filters: {
        services: { values: [where.service] },
        ...(search ? { searchQuery: { value: search.slice(0, 250) } } : {}),
        ...(state ? { states: { values: [state] } } : {}),
      },
      limit: limitOf(query, 20),
    },
    shape: (json) =>
      jsons(dataOf(json))
        .filter((one) => one.service === where.service)
        .map((one) => ({
          id: one.issueId,
          title: one.title,
          env: one.env,
          state: one.state,
          times: one.exceptionCount,
          firstSeen: when(one.firstSeenAt),
          lastSeen: when(one.lastSeenAt),
          message: one.sampleExceptionMessage,
          grouping: one.groupingInformation ?? null,
        })),
  };
}

const SOURCES = ['logs', 'traces', 'metrics'];
const PLAIN = ['count', 'unique-count', 'average', 'sum', 'min', 'max'];
const WINDOWS: Array<[string, number]> = [
  ['10s', 10_000],
  ['1m', 60_000],
  ['5m', 300_000],
  ['15m', 900_000],
  ['1h', 3_600_000],
  ['6h', 21_600_000],
  ['1d', DAY],
];
const POINTS = 60;
const MAX_GROUPS = 10;

function aggregateOf(given: string, field: string | null, source: string): object {
  const percentile = /^p(50|75|90|95|99)$/.exec(given)?.[1];
  // tone: keep, answers to the agent.
  if (!percentile && !PLAIN.includes(given)) throw new ActionRefused(`\`aggregate\` es uno de ${PLAIN.join(', ')}, p50, p95 o p99`);
  if (!field && (given !== 'count' || source === 'metrics')) throw new ActionRefused('falta `field`: el campo o la métrica');
  const of = field ? { field: fieldOf(field) } : {};

  return percentile ? { type: 'percentile', percentile: Number(percentile), ...of } : { type: given, ...of };
}

function series(where: At, query: URLSearchParams): ToolRead {
  queryOf(query, [...TIME, 'source', 'aggregate', 'field', 'groupBy', 'query']);
  const source = query.get('source') ?? 'logs';
  // tone: keep, an answer to the agent.
  if (!SOURCES.includes(source)) throw new ActionRefused(`\`source\` es uno de ${SOURCES.join(', ')}`);
  const times = timesOf(query);
  const window = WINDOWS.find(([, ms]) => (times.to - times.from) / ms <= POINTS)?.[0] ?? '1d';
  const groupBy = query.get('groupBy');

  return {
    path: pathOf('/v2/aggregation/multi-query/timeseries', where),
    body: {
      timeRange: times,
      dataSource: source,
      aggregationWindow: window,
      queries: [{ aggregate: aggregateOf(query.get('aggregate') ?? 'count', query.get('field'), source), filter: scoped(where.service, query) }],
      ...(groupBy ? { groupBy: [{ fields: groupBy.split(',').map(fieldOf), limit: MAX_GROUPS }] } : {}),
    },
    shape: (json) => {
      const data = dataOf(json);
      const stamps = isJson(data) && Array.isArray(data.timestamps) ? data.timestamps : [];

      return {
        window,
        times: stamps.map(when),
        series: listIn(json, 'series').map(({ group, values }) => ({
          group,
          values: jsons(values).length ? jsons(values).map((one) => one.q1 ?? null) : values,
        })),
      };
    },
  };
}

function metrics(where: At, query: URLSearchParams): ToolRead {
  queryOf(query, ['search', 'limit']);
  const search = query.get('search');
  const sent = { ...seconds(timesOf(new URLSearchParams())), limit: limitOf(query, 100), ...(search ? { search: search.slice(0, 250) } : {}) };

  return {
    path: pathOf('/v1/metrics', where, sent),
    shape: (json) => jsons(dataOf(json)).map(({ name, type, unit, description }) => ({ name, type, unit, description })),
  };
}

const servicesOf = (cluster: string | undefined, more: object) => ({ statsWindow: '24h', limit: 1_000, ...(cluster ? { clusterId: cluster } : {}), ...more });

const service = (where: At): ToolRead => ({
  path: '/v1/services/query',
  body: servicesOf(where.cluster, { filters: { searchQuery: { value: where.service } } }),
  // Who is on its team isn't told.
  shape: (json) =>
    jsons(dataOf(json))
      .filter((one) => one.serviceName === where.service)
      .map(({ teams: _, id: __, ...one }) => one),
});

// Its manual: where the agent learns to write a query.
function docs(rest: string[], query: URLSearchParams): ToolRead {
  if (rest.length) return { path: `/v1/docs${queryOf(new URLSearchParams({ path: rest.join('/') }), ['path'])}${queryOf(query, [])}`, shape: dataOf };
  queryOf(query, ['search']);
  const search = (query.get('search') ?? '').slice(0, 250);
  // tone: keep, an answer to the agent.
  if (!search) throw new ActionRefused("falta qué buscar: '/docs?search=query syntax'");

  return {
    path: `/v1/docs/search?${new URLSearchParams({ query: search })}`,
    shape: (json) =>
      jsons(dataOf(json))
        .slice(0, 15)
        .map(({ path, title, excerpt }) => ({ path, title, excerpt })),
  };
}

function read(resource: string, { parts, query }: AskedPath): ToolRead {
  const where = at(resource);
  const [what, second, ...rest] = parts;
  if (what === 'docs') return docs(parts.slice(1), query);

  const path = parts.join('/');
  if (path === 'logs/patterns') return patterns(where, query);
  if (path === 'logs/patterns/new') return newPatterns(where, query);
  if (what === 'traces' && /^[0-9a-f]{16,64}$/i.test(second ?? '') && !rest.length) return trace(where, second!, query);
  if (path === 'logs' || path === 'traces') return events(path, where, query);
  if (path === 'issues') return issues(where, query);
  if (path === 'series') return series(where, query);
  if (path === 'metrics') return metrics(where, query);
  if (path === 'service') {
    queryOf(query, []);

    return service(where);
  }

  throw unknownPath(GUIDE);
}

const MAX_CLUSTERS = 10;

// The services seen in the last day, in each cluster.
async function probe(json: ToolJson): Promise<string[]> {
  const clusters = jsons(dataOf(await json('/v1/clusters'))).flatMap(({ id }) => (typeof id === 'string' ? [id] : []));
  const asked = clusters.length > 1 ? clusters.slice(0, MAX_CLUSTERS) : [undefined];
  const each = await Promise.all(
    asked.map(async (cluster) =>
      jsons(dataOf(await json('/v1/services/query', servicesOf(cluster, {})))).map(
        ({ serviceName }) => `${String(serviceName)}${cluster ? `@${cluster}` : ''}`,
      ),
    ),
  );

  return [...new Set(each.flat())].filter((one) => SERVICE.test(one)).sort();
}

export const tsuga: ToolKind = { id: 'tsuga', resource: { valid: (given) => SERVICE.test(given) }, guide: GUIDE, probe, read };
