import { ActionRefused } from '../actions/refused.js';
import { framesOf, jsonList, optionsOf, panelQuery, panelsOf, variablesOf } from './grafana-panel.js';
import { NOT_THERE, queryOf, unknownPath, type AskedPath, type ToolJson, type ToolKind, type ToolRead } from './kind.js';

// Grafana (#1671): the dashboards of one folder, the data their panels show
// and its alerts. The resource is the folder, by its name and its identifier:
// `Tienda (fe1x2)`, for a person to know which one it is.

const FOLDER = /^(?:.{1,200} )?\(([\w-]{1,40})\)$/;
const UID = /^[\w-]{1,80}$/;
// The dashboards outside any folder.
const LOOSE = 'general';

// tone: keep, the agent reads it.
const GUIDE = [
  'Rutas: `/dashboards` (los de la carpeta; también `query` y `tag`), `/dashboards/<uid>` (sus paneles y sus variables, con los valores que aceptan),',
  '`/dashboards/<uid>/panels/<id>?from=now-6h&to=now` (los datos que muestra un panel; con `var-<nombre>=<valor>` cambia una variable a otro de sus valores)',
  'y `/alerts` (las alertas activas y desde cuándo; con `state=all`, todas).',
  'No se escriben consultas: solo se piden las que ya están guardadas en un panel.',
].join(' ');

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const uidOf = (resource: string) => FOLDER.exec(resource)?.[1] ?? '';

// A dashboard is asked by its identifier alone: of another folder, it isn't there.
function dashboardOf(json: unknown, folder: string): Json {
  const { meta, dashboard } = isJson(json) ? json : {};
  if (!isJson(meta) || !isJson(dashboard) || (meta.folderUid || LOOSE) !== folder) throw new ActionRefused(NOT_THERE);

  return dashboard;
}

const MAX_OPTIONS = 50;

const described = (dashboard: Json) => ({
  uid: dashboard.uid,
  title: dashboard.title,
  time: dashboard.time ?? null,
  variables: variablesOf(dashboard).map((variable) => ({
    name: variable.name,
    now: isJson(variable.current) ? variable.current.value : null,
    options: optionsOf(variable).slice(0, MAX_OPTIONS),
  })),
  panels: panelsOf(dashboard).map(({ id, title, type, description }) => ({ id, title, type, ...(description ? { description } : {}) })),
});

// A moment of Grafana's (`now-6h`) or its milliseconds.
function moment(query: URLSearchParams, key: string, otherwise: string): string {
  const given = query.get(key) ?? otherwise;
  // tone: keep, an answer to the agent.
  if (!/^(now(-\d{1,5}[smhdwMy])?(\/[smhdwMy])?|\d{10,13})$/.test(given)) throw new ActionRefused(`\`${key}\` va como now-6h, o en milisegundos`);

  return given;
}

function panel(folder: string, uid: string, id: string, query: URLSearchParams): ToolRead {
  const names = [...query.keys()].filter((key) => key.startsWith('var-'));
  queryOf(query, ['from', 'to', ...names]);
  const asked = {
    from: moment(query, 'from', 'now-6h'),
    to: moment(query, 'to', 'now'),
    chosen: new Map(names.map((key) => [key.slice(4), query.get(key)!])),
  };

  return {
    path: `/api/dashboards/uid/${uid}`,
    then: (json) => {
      const dashboard = dashboardOf(json, folder);
      const found = panelsOf(dashboard).find((one) => String(one.id) === id);
      if (!found) throw new ActionRefused(NOT_THERE);
      const changes = jsonList(found.transformations).map((one) => one.id);

      return {
        path: '/api/ds/query',
        body: panelQuery(dashboard, found, asked),
        shape: (data) => ({
          title: found.title,
          from: asked.from,
          to: asked.to,
          // What the panel does to them in the browser isn't done here.
          ...(changes.length ? { transformedByPanel: changes } : {}),
          results: framesOf(data),
        }),
      };
    },
  };
}

function alerts(folder: string, query: URLSearchParams): ToolRead {
  queryOf(query, ['state']);
  const all = query.get('state') === 'all';

  return {
    path: `/api/prometheus/grafana/api/v1/rules?folder_uid=${folder}`,
    shape: (json) =>
      jsonList(isJson(json) && isJson(json.data) ? json.data.groups : null)
        // One that doesn't know the filter gives those of every folder.
        .filter((group) => group.folderUid === folder)
        .flatMap((group) => jsonList(group.rules))
        .filter((rule) => all || rule.state !== 'inactive')
        .map(({ uid, name, state, health, lastError, activeAt, labels, annotations, alerts: active }) => ({
          ...{ uid, name, state, health, ...(lastError ? { lastError } : {}), activeAt: activeAt ?? null, labels, annotations },
          active: jsonList(active)
            .slice(0, MAX_OPTIONS)
            .map((one) => ({ state: one.state, since: one.activeAt, value: one.value, labels: one.labels })),
        })),
  };
}

function read(resource: string, { parts, query }: AskedPath): ToolRead {
  const folder = uidOf(resource);
  const [what, uid, inside, id, ...rest] = parts;
  if (rest.length) throw unknownPath(GUIDE);

  if (what === 'alerts' && uid === undefined) return alerts(folder, query);
  if (what === 'dashboards' && uid === undefined) {
    queryOf(query, ['query', 'tag']);
    const sent = new URLSearchParams([...query, ['type', 'dash-db'], ['folderUIDs', folder], ['limit', '200']]);

    return {
      path: `/api/search?${sent}`,
      shape: (json) =>
        jsonList(json)
          .filter((one) => (one.folderUid || LOOSE) === folder)
          .map(({ uid: one, title, tags }) => ({ uid: one, title, tags })),
    };
  }
  if (what === 'dashboards' && UID.test(uid!)) {
    if (inside === undefined) return { path: `/api/dashboards/uid/${uid}${queryOf(query, [])}`, shape: (json) => described(dashboardOf(json, folder)) };
    if (inside === 'panels' && /^\d{1,10}$/.test(id ?? '')) return panel(folder, uid!, id!, query);
  }

  throw unknownPath(GUIDE);
}

// The folders, the ones inside another with its name before.
async function probe(json: ToolJson): Promise<string[]> {
  const found = jsonList(await json('/api/search?type=dash-folder&limit=1000')).filter((one) => typeof one.uid === 'string' && UID.test(one.uid));
  const named = found.map((one) => `${one.folderTitle ? `${String(one.folderTitle)}/` : ''}${String(one.title)} (${String(one.uid)})`);
  const loose = jsonList(await json(`/api/search?type=dash-db&folderUIDs=${LOOSE}&limit=50`)).some((one) => !one.folderUid);

  return [...named.filter((one) => FOLDER.test(one)).sort(), ...(loose ? [`Sin carpeta (${LOOSE})`] : [])];
}

export const grafana: ToolKind = { id: 'grafana', resource: { valid: (given) => FOLDER.test(given) }, guide: GUIDE, probe, read };
