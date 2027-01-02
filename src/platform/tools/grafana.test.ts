import { describe, expect, it } from 'vitest';
import { grafana } from './grafana.js';
import { askedPath } from './kind.js';

// What may be read of Grafana (#1671): one folder, and of its data sources
// only what its panels already ask.

const FOLDER = 'Tienda (fe1x2)';
const read = (path: string) => grafana.read(FOLDER, askedPath(path));

const SQL = { uid: 'base', type: 'postgres' };
const PROM = { uid: 'prom', type: 'prometheus' };
const list = [
  { name: 'pais', current: { value: 'HN' }, options: [{ value: '$__all' }, { value: 'HN' }, { value: "O'Higgins" }] },
  { name: 'sede', current: { value: ['$__all'] }, options: [{ value: '$__all' }, { value: 'a.1' }, { value: 'b' }] },
  { name: 'sin', type: 'query', current: {} },
  { name: 'fuente', type: 'datasource', current: { value: 'prom-2' } },
];
const query = (rawSql: string, more = {}) => ({ refId: 'A', rawSql, ...more });
const panels = [
  {
    id: 1,
    title: 'Pedidos',
    type: 'timeseries',
    datasource: SQL,
    targets: [query("select $__time(at) from orders where country = '$pais' and site in ($sede)")],
  },
  {
    id: 2,
    title: 'Fila',
    type: 'row',
    panels: [{ id: 3, title: 'Errores', type: 'stat', datasource: PROM, targets: [{ refId: 'A', expr: 'rate(x{site=~"${sede}"}[$__rate_interval])' }] }],
  },
  { id: 4, title: 'Sin valor', datasource: SQL, targets: [query('select $sin')] },
  { id: 5, title: 'Texto', type: 'text' },
  { id: 6, title: 'De otro', datasource: { uid: '-- Dashboard --' }, targets: [{ refId: 'A' }] },
  { id: 7, title: 'Por defecto', targets: [query('select 1')] },
  {
    id: 8,
    title: 'Fuente',
    datasource: { type: 'prometheus', uid: '${fuente}' },
    targets: [
      { refId: 'A', expr: 'up' },
      { refId: 'B', expr: 'down', hide: true },
    ],
  },
];
const answer = (folderUid = 'fe1x2') => ({ meta: { folderUid }, dashboard: { uid: 'ventas', title: 'Ventas', panels, templating: { list } } });
const asked = (path: string, json = answer()) => read(path).then!(json);
const queries = (path: string) => (asked(path).body as { queries: Array<Record<string, unknown>> }).queries;

describe('Grafana', () => {
  it('lists the dashboards of its folder and no other', () => {
    const { path, shape } = read('/dashboards?query=ventas');

    expect(path).toBe('/api/search?query=ventas&type=dash-db&folderUIDs=fe1x2&limit=200');
    expect(shape!([{ uid: 'a', title: 'Ventas', tags: [], folderUid: 'fe1x2' }, { uid: 'b', title: 'Pagos', folderUid: 'otra' }, { uid: 'c' }], {})).toEqual([
      { uid: 'a', title: 'Ventas', tags: [] },
    ]);
  });

  it('says the panels of a dashboard, those of a closed row too', () => {
    const shown = read('/dashboards/ventas').shape!(answer(), {}) as { panels: Array<{ id: number }>; variables: unknown[] };

    expect(shown.panels.map((panel) => panel.id)).toEqual([1, 3, 4, 5, 6, 7, 8]);
    expect(shown.variables[0]).toEqual({ name: 'pais', now: 'HN', options: ['HN', "O'Higgins"] });
  });

  it("isn't there when it's of another folder", () => {
    expect(() => read('/dashboards/ventas').shape!(answer('otra'), {})).toThrow('no existe');
    expect(() => asked('/dashboards/ventas/panels/1', answer('otra'))).toThrow('no existe');
    expect(() => asked('/dashboards/ventas/panels/1', answer(''))).toThrow('no existe');
  });

  it("sends a panel's saved query with its variables filled in", () => {
    expect(asked('/dashboards/ventas/panels/1?from=now-100m').path).toBe('/api/ds/query');
    expect(queries('/dashboards/ventas/panels/1?from=now-100m')).toEqual([
      { ...query("select $__time(at) from orders where country = 'HN' and site in ('a.1','b')"), datasource: SQL, intervalMs: 60_000, maxDataPoints: 100 },
    ]);
    expect(queries('/dashboards/ventas/panels/3')[0]!.expr).toBe('rate(x{site=~"(a\\.1|b)"}[$__rate_interval])');
  });

  it('leaves out a hidden query, and finds a data source said by a variable', () => {
    expect(queries('/dashboards/ventas/panels/8')).toMatchObject([{ expr: 'up', datasource: { uid: 'prom-2' } }]);
  });

  it('takes only a value the variable lists: it goes inside the query', () => {
    expect(queries('/dashboards/ventas/panels/1?var-sede=b')[0]!.rawSql).toContain('site in (b)');
    for (const value of ['SV', "x' or '1'='1", '$__all'])
      expect(() => asked(`/dashboards/ventas/panels/1?var-pais=${encodeURIComponent(value)}`)).toThrow('solo puede ser');
    expect(() => asked('/dashboards/ventas/panels/1?var-otra=1')).toThrow('no tiene la variable');
  });

  it.each([
    [4, 'no tiene un valor guardado'],
    [5, 'no tiene una consulta propia'],
    [6, 'no tiene una consulta propia'],
    [7, 'no dice su fuente'],
    [99, 'no existe'],
  ])('says why panel %i cannot be asked', (id, why) => {
    expect(() => asked(`/dashboards/ventas/panels/${id}`)).toThrow(why);
  });

  it('gives back columns and rows, the last ones', () => {
    const frame = {
      schema: {
        fields: [
          { name: 'time', type: 'time' },
          { name: 'pedidos', labels: { pais: 'HN' } },
        ],
      },
      data: { values: [Array.from({ length: 250 }, (_, i) => i * 1000), Array.from({ length: 250 }, (_, i) => i)] },
    };
    const { results } = asked('/dashboards/ventas/panels/1').shape!({ results: { A: { frames: [frame] } } }, {}) as { results: any[] };

    expect(results[0].series[0]).toMatchObject({ columns: ['time', { name: 'pedidos', labels: { pais: 'HN' } }], skipped: 50 });
    expect(results[0].series[0].rows[0]).toEqual(['1970-01-01T00:00:50.000Z', 50]);
  });

  it('says the alerts that are on, of its folder', () => {
    const rule = (name: string, state: string) => ({ uid: name, name, state, health: 'ok', alerts: [] });
    const json = {
      data: {
        groups: [
          { folderUid: 'fe1x2', rules: [rule('a', 'firing'), rule('b', 'inactive')] },
          { folderUid: 'otra', rules: [rule('c', 'firing')] },
        ],
      },
    };
    const names = (path: string) => (read(path).shape!(json, {}) as Array<{ name: string }>).map((one) => one.name);

    expect([names('/alerts'), names('/alerts?state=all')]).toEqual([['a'], ['a', 'b']]);
  });

  it.each([
    '/datasources',
    '/query',
    '/dashboards?folderUIDs=otra',
    '/dashboards/ventas/panels/1?from=ayer',
    '/dashboards/ventas/panels/1?query=x',
    '/dashboards/ventas/panels/x',
    '/alerts/a',
  ])('refuses %s', (path) => {
    expect(() => read(path)).toThrow();
  });

  it('lists the folders by their name, and what is outside any', async () => {
    const json = async (path: string) =>
      path.includes('dash-folder')
        ? [
            { uid: 'b2', title: 'Web', folderTitle: 'Tienda' },
            { uid: 'fe1x2', title: 'Tienda' },
          ]
        : [{ uid: 'suelto' }];

    expect(await grafana.probe(json)).toEqual(['Tienda (fe1x2)', 'Tienda/Web (b2)', 'Sin carpeta (general)']);
    expect(['Tienda', 'Tienda (a/b)', '(x)&type=y', ''].map(grafana.resource!.valid)).toEqual([false, false, false, false]);
  });
});
