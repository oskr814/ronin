import { ActionRefused } from '../actions/refused.js';
import { queryOf, unknownPath, type AskedPath, type ToolJson, type ToolKind, type ToolRead } from './kind.js';

// SonarQube (#1671): what its analysis says of one project. The resource is
// the project's key. A server of one's own and SonarQube Cloud name some
// parameters differently, and each ignores the other's: both go.

const API = '/api';
const KEY = /^[\w.:-]{1,400}$/;
const PAGE = 50;
const MAX_PAGE = 200;
const METRICS = [
  'alert_status',
  'coverage',
  'new_coverage',
  'duplicated_lines_density',
  'new_duplicated_lines_density',
  'bugs',
  'vulnerabilities',
  'code_smells',
  'security_hotspots',
  'ncloc',
];

// tone: keep, the agent reads it.
const GUIDE = [
  'Rutas: `/issues` (los hallazgos abiertos, con su archivo y su línea; también `file=src/total.ts`, `severities`, `types`, `impactSeverities`, `impactSoftwareQualities`, `rules`, `inNewCodePeriod=true`, `resolved`, `ps` y `p`, la página),',
  '`/quality-gate` (si pasa, y qué condición no se cumple), `/measures` (cobertura, duplicación y cuántos hallazgos hay; `metrics=coverage,bugs` elige otras),',
  '`/files?metric=coverage` (los archivos con el valor más bajo de una medida; con `asc=false`, el más alto), `/hotspots` (los puntos de seguridad por revisar), `/analyses` (los últimos análisis, con su versión y su commit),',
  '`/branches` y `/pull-requests` (los que se analizaron). Todas, menos las tres últimas, aceptan `branch=<rama>` o `pullRequest=<número>`; sin eso, es la rama principal.',
].join(' ');

const WHERE = ['branch', 'pullRequest'];
const PAGED = ['p', 'ps'];
const ISSUES = [
  ...WHERE,
  ...PAGED,
  ...['file', 'severities', 'types', 'impactSeverities', 'impactSoftwareQualities', 'rules', 'inNewCodePeriod', 'resolved'],
  ...['issueStatuses', 'statuses', 'languages', 'tags', 'createdAfter', 'createdBefore'],
];

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (json: unknown, key: string): Json[] => {
  const list = isJson(json) ? json[key] : null;

  return Array.isArray(list) ? list.filter(isJson) : [];
};

const only = (one: Json, keys: readonly string[]): Json => Object.fromEntries(keys.flatMap((key) => (one[key] === undefined ? [] : [[key, one[key]]])));

// Of an address: what was asked, less what's given here, and never another project.
function pathOf(call: string, query: URLSearchParams, known: readonly string[], set: Record<string, string>): string {
  queryOf(query, known);
  const sent = new URLSearchParams(query);
  for (const [key, value] of Object.entries(set)) sent.set(key, value);

  return `${API}/${call}?${sent}`;
}

const paged = (query: URLSearchParams) => ({ ps: String(Math.min(Math.max(Number(query.get('ps')) || PAGE, 1), MAX_PAGE)) });

const pageOf = (json: unknown) => {
  const paging = isJson(json) && isJson(json.paging) ? json.paging : {};

  return { total: paging.total ?? null, page: paging.pageIndex ?? 1 };
};

// `proyecto:src/a.ts`, as its path in the repository.
const fileOf = (component: unknown, project: string) =>
  typeof component === 'string' && component.startsWith(`${project}:`) ? component.slice(project.length + 1) : null;

// One file of the project: a comma would be a second one, of any project.
function componentOf(project: string, file: string | null): string {
  if (file === null) return project;
  // tone: keep, an answer to the agent.
  if (!file || file.includes(',')) throw new ActionRefused('`file` es un solo archivo, con su ruta en el repositorio');

  return `${project}:${file}`;
}

const ISSUE = ['key', 'rule', 'type', 'severity', 'impacts', 'line', 'message', 'status', 'issueStatus', 'resolution', 'effort', 'creationDate', 'tags'];

function issues(project: string, query: URLSearchParams): ToolRead {
  const component = componentOf(project, query.get('file'));
  const sent = new URLSearchParams(query);
  sent.delete('file');
  const open = !['resolved', 'issueStatuses', 'statuses'].some((key) => query.has(key));
  queryOf(query, ISSUES);

  return {
    path: pathOf('issues/search', sent, ISSUES, { components: component, componentKeys: component, ...paged(query), ...(open ? { resolved: 'false' } : {}) }),
    // Whose they are isn't told: neither who wrote the line nor who has it assigned.
    shape: (json) => ({
      ...pageOf(json),
      issues: listOf(json, 'issues')
        .filter((issue) => issue.project === project)
        .map((issue) => ({ file: fileOf(issue.component, project), ...only(issue, ISSUE) })),
    }),
  };
}

function metricsOf(given: string | null): string {
  if (given === null) return METRICS.join(',');
  // tone: keep, an answer to the agent.
  if (!/^[a-z0-9_]+(,[a-z0-9_]+){0,14}$/.test(given)) throw new ActionRefused('`metrics` va con las claves de SonarQube, separadas por comas: coverage,bugs');

  return given;
}

// A measure of new code comes apart, in a period.
const valueOf = (measure: Json) => measure.value ?? (isJson(measure.period) ? measure.period.value : null) ?? null;
const valuesOf = (component: unknown) => Object.fromEntries(listOf(component, 'measures').map((one) => [String(one.metric), valueOf(one)]));

function measures(project: string, query: URLSearchParams): ToolRead {
  const sent = new URLSearchParams(query);
  sent.delete('metrics');
  queryOf(query, [...WHERE, 'metrics']);

  return {
    path: pathOf('measures/component', sent, WHERE, { component: project, metricKeys: metricsOf(query.get('metrics')) }),
    shape: (json) => valuesOf(isJson(json) ? json.component : null),
  };
}

function files(project: string, query: URLSearchParams): ToolRead {
  const sent = new URLSearchParams(query);
  sent.delete('metric');
  queryOf(query, [...WHERE, ...PAGED, 'metric', 'asc']);
  const metric = metricsOf(query.get('metric') ?? 'coverage');
  // tone: keep, an answer to the agent.
  if (metric.includes(',')) throw new ActionRefused('`metric` es una sola');

  return {
    path: pathOf('measures/component_tree', sent, [...WHERE, ...PAGED, 'asc'], {
      component: project,
      metricKeys: metric,
      qualifiers: 'FIL',
      s: 'metric',
      metricSort: metric,
      metricSortFilter: 'withMeasuresOnly',
      ...paged(query),
    }),
    shape: (json) => ({ ...pageOf(json), files: listOf(json, 'components').map((one) => ({ file: one.path ?? null, ...valuesOf(one) })) }),
  };
}

const HOTSPOT = ['key', 'securityCategory', 'vulnerabilityProbability', 'status', 'resolution', 'line', 'message', 'creationDate', 'ruleKey'];

const hotspots = (project: string, query: URLSearchParams): ToolRead => ({
  path: pathOf('hotspots/search', query, [...WHERE, ...PAGED, 'status', 'resolution', 'inNewCodePeriod'], { project, projectKey: project, ...paged(query) }),
  shape: (json) => ({
    ...pageOf(json),
    hotspots: listOf(json, 'hotspots')
      .filter((one) => one.project === project)
      .map((one) => ({ file: fileOf(one.component, project), ...only(one, HOTSPOT) })),
  }),
});

function read(project: string, { parts, query }: AskedPath): ToolRead {
  const [what, ...rest] = parts;
  if (rest.length) throw unknownPath(GUIDE);

  if (what === 'issues') return issues(project, query);
  if (what === 'quality-gate')
    return {
      path: pathOf('qualitygates/project_status', query, WHERE, { projectKey: project }),
      shape: (json) => {
        const status = isJson(json) ? json.projectStatus : null;

        return { status: isJson(status) ? status.status : null, conditions: listOf(status, 'conditions') };
      },
    };
  if (what === 'measures') return measures(project, query);
  if (what === 'files') return files(project, query);
  if (what === 'hotspots') return hotspots(project, query);
  if (what === 'analyses')
    return {
      path: pathOf('project_analyses/search', query, ['branch', ...PAGED], { project, ...paged(query) }),
      shape: (json) => ({ ...pageOf(json), analyses: listOf(json, 'analyses').map((one) => only(one, ['date', 'projectVersion', 'revision'])) }),
    };
  if (what === 'branches')
    return {
      path: pathOf('project_branches/list', query, [], { project }),
      shape: (json) => listOf(json, 'branches').map((one) => only(one, ['name', 'isMain', 'status', 'analysisDate'])),
    };
  if (what === 'pull-requests')
    return {
      path: pathOf('project_pull_requests/list', query, [], { project }),
      shape: (json) => listOf(json, 'pullRequests').map((one) => only(one, ['key', 'title', 'branch', 'base', 'status', 'analysisDate'])),
    };

  throw unknownPath(GUIDE);
}

const MAX_ORGS = 10;
const keysOf = (json: unknown, list: string) => listOf(json, list).flatMap((one) => (typeof one.key === 'string' && KEY.test(one.key) ? [one.key] : []));

// SonarQube Cloud lists the projects of an organization, and a server of one's own has none.
async function probe(json: ToolJson): Promise<string[]> {
  const orgs = await json(`${API}/organizations/search?member=true&ps=${MAX_ORGS}`).catch(() => null);
  const all = `${API}/components/search?qualifiers=TRK&ps=500`;
  if (orgs === null) return keysOf(await json(all), 'components').sort();

  const each = await Promise.all(keysOf(orgs, 'organizations').map(async (org) => keysOf(await json(`${all}&organization=${org}`), 'components')));

  return each.flat().sort();
}

export const sonarqube: ToolKind = { id: 'sonarqube', resource: { valid: (given) => KEY.test(given) }, guide: GUIDE, probe, read };
