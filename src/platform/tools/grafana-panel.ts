import { ActionRefused } from '../actions/refused.js';

// The data of a Grafana panel (#1671). A Grafana token may ask anything of any
// data source, also a database, so the agent never writes a query: it names a
// panel, and what's sent is the query saved in it, with its variables filled in.

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const jsonList = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);

// A closed row keeps its panels inside.
export const panelsOf = (dashboard: Json): Json[] => jsonList(dashboard.panels).flatMap((panel) => (panel.type === 'row' ? jsonList(panel.panels) : [panel]));

export const variablesOf = (dashboard: Json): Json[] => jsonList(isJson(dashboard.templating) ? dashboard.templating.list : null);

const ALL = '$__all';
const texts = (value: unknown): string[] =>
  [value]
    .flat()
    .filter((one): one is string | number => typeof one === 'string' || typeof one === 'number')
    .map(String);
export const optionsOf = (variable: Json): string[] =>
  jsonList(variable.options)
    .flatMap((option) => texts(option.value))
    .filter((value) => value !== ALL);

interface Filled {
  values: string[];
  // Written as it is: what its dashboard says «all» means.
  raw?: string;
}

// The value saved with its dashboard, or another of those it lists.
function filledOf(variable: Json, asked: string | null): Filled | null {
  const name = String(variable.name);
  const options = optionsOf(variable);
  if (asked !== null) {
    // tone: keep, an answer to the agent.
    if (!options.includes(asked))
      throw new ActionRefused(
        options.length
          ? `"${name}" solo puede ser ${options.slice(0, 30).join(', ')}`
          : `"${name}" no lista sus valores en el panel: se usa el que tiene guardado`,
      );

    return { values: [asked] };
  }

  const current = isJson(variable.current) ? texts(variable.current.value) : [];
  if (!current.includes(ALL)) return current.length ? { values: current } : variable.type === 'constant' ? { values: texts(variable.query) } : null;
  if (typeof variable.allValue === 'string' && variable.allValue) return { values: [], raw: variable.allValue };

  return options.length ? { values: options } : null;
}

const byRegex = (type: unknown) => typeof type === 'string' && /prometheus|loki|mimir|tempo|elasticsearch|influx|graphite/i.test(type);
const escaped = (value: string) => value.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&');

function written({ values, raw }: Filled, format: string | undefined, source: unknown): string {
  if (raw !== undefined) return raw;
  if (format === 'csv' || format === 'raw') return values.join(',');
  if (format === 'pipe') return values.join('|');
  if (format === 'singlequote' || format === 'sqlstring') return values.map((value) => `'${value.replaceAll("'", "''")}'`).join(',');
  if (format === 'doublequote') return values.map((value) => `"${value.replaceAll('"', '\\"')}"`).join(',');
  if (format === 'regex') return values.length === 1 ? escaped(values[0]!) : `(${values.map(escaped).join('|')})`;
  if (values.length === 1) return values[0]!;

  return byRegex(source) ? `(${values.map(escaped).join('|')})` : values.map((value) => `'${value.replaceAll("'", "''")}'`).join(',');
}

const VARIABLE = /\$\{(\w+)(?:\.[\w.]+)?(?::([\w-]+))?\}|\[\[(\w+)(?::([\w-]+))?\]\]|\$(\w+)/g;

function fill(value: unknown, filled: Map<string, Filled | null>, source: unknown): unknown {
  if (typeof value === 'string')
    return value.replace(VARIABLE, (whole, a?: string, aFormat?: string, b?: string, bFormat?: string, c?: string) => {
      const name = (a ?? b ?? c)!;
      // Grafana's own ($__interval) and what isn't a variable stay for the data source.
      if (!filled.has(name)) return whole;
      const one = filled.get(name);
      // tone: keep, an answer to the agent.
      if (!one) throw new ActionRefused(`el panel usa la variable "${name}", que no tiene un valor guardado: no se puede consultar desde aquí`);

      return written(one, aFormat ?? bFormat, source);
    });
  if (Array.isArray(value)) return value.map((one) => fill(one, filled, source));
  if (!isJson(value)) return value;

  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, fill(inner, filled, source)]));
}

// tone: keep, answers to the agent.
const NO_QUERY = 'ese panel no tiene una consulta propia que se pueda pedir: es de texto, de la biblioteca o muestra los datos de otro';
const NO_SOURCE = 'ese panel no dice su fuente de datos, usa la que Grafana tiene por defecto: no se puede consultar desde aquí';

const POINTS = 100;
const SECONDS: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800, M: 2_592_000, y: 31_536_000 };

const millis = (moment: string, now: number): number => {
  if (/^\d+$/.test(moment)) return Number(moment);
  const [, count, unit] = /^now-(\d+)(\w)/.exec(moment) ?? [];

  return now - Number(count ?? 0) * (SECONDS[unit ?? 's'] ?? 0) * 1_000;
};

// How far apart its points are, for the whole time to fit in them.
function intervalOf(from: string, to: string): number {
  const now = Date.now();

  return Math.max(Math.ceil((millis(to, now) - millis(from, now)) / POINTS), 1_000);
}

export interface Asked {
  from: string;
  to: string;
  // The variables asked for, by name.
  chosen: Map<string, string>;
}

// What Grafana is asked for a panel: its saved queries and nothing of the agent's but the time.
export function panelQuery(dashboard: Json, panel: Json, { from, to, chosen }: Asked): object {
  const variables = variablesOf(dashboard);
  const unknown = [...chosen.keys()].find((name) => !variables.some((variable) => variable.name === name));
  // tone: keep, an answer to the agent.
  if (unknown !== undefined) throw new ActionRefused(`el panel no tiene la variable "${unknown}"`);
  const filled = new Map(variables.map((variable) => [String(variable.name), fillOr(variable, chosen)]));

  const shown = jsonList(panel.targets);
  // A hidden query may be what another one computes from.
  const computes = shown.some((target) => isJson(target.datasource) && target.datasource.uid === '__expr__');
  const targets = shown.filter((target) => computes || target.hide !== true);
  if (!targets.length) throw new ActionRefused(NO_QUERY);

  const intervalMs = intervalOf(from, to);

  const queries = targets.map((target) => {
    const source = [target.datasource, panel.datasource].find((one) => isJson(one) && typeof one.uid === 'string' && !/^-- Mixed --$/.test(one.uid));
    if (!isJson(source)) throw new ActionRefused(NO_SOURCE);
    if (source.uid === '-- Dashboard --') throw new ActionRefused(NO_QUERY);
    const datasource = fill(source, filled, null) as Json;

    return { ...(fill(target, filled, datasource.type) as Json), datasource, intervalMs, maxDataPoints: POINTS };
  });

  return { from, to, queries };
}

const fillOr = (variable: Json, chosen: Map<string, string>) => filledOf(variable, chosen.get(String(variable.name)) ?? null);

const MAX_FRAMES = 40;
const MAX_ROWS = 200;

// Its columns and rows, the last ones when there are too many.
export function framesOf(json: unknown): object[] {
  const results = isJson(json) && isJson(json.results) ? Object.entries(json.results) : [];

  return results.map(([query, result]) => {
    const one = isJson(result) ? result : {};
    const frames = jsonList(one.frames);

    return {
      query,
      ...(typeof one.error === 'string' ? { error: one.error } : {}),
      series: frames.slice(0, MAX_FRAMES).map(rowsOf),
      ...(frames.length > MAX_FRAMES ? { more: frames.length - MAX_FRAMES } : {}),
    };
  });
}

function rowsOf(frame: Json): object {
  const schema = isJson(frame.schema) ? frame.schema : {};
  const fields = jsonList(schema.fields);
  const data = isJson(frame.data) && Array.isArray(frame.data.values) ? frame.data.values : [];
  const columns = fields.map((_, i) => (Array.isArray(data[i]) ? (data[i] as unknown[]) : []));
  const total = Math.max(0, ...columns.map((column) => column.length));
  const from = Math.max(0, total - MAX_ROWS);

  return {
    ...(typeof schema.name === 'string' && schema.name ? { name: schema.name } : {}),
    columns: fields.map(({ name, labels }) => (isJson(labels) && Object.keys(labels).length ? { name, labels } : name)),
    rows: Array.from({ length: total - from }, (_, row) => columns.map((column, i) => cell(column[from + row], fields[i]!.type))),
    ...(from ? { skipped: from } : {}),
  };
}

const cell = (value: unknown, type: unknown) => (type === 'time' && typeof value === 'number' ? new Date(value).toISOString() : (value ?? null));
