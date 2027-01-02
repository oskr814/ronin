import { describe, expect, it } from 'vitest';
import { askedPath, type ToolJson } from './kind.js';
import { tsuga } from './tsuga.js';

// What may be read of Tsuga (#1671): one service.

const read = (path: string, resource = 'checkout') => tsuga.read(resource, askedPath(path));
const sent = (path: string, resource?: string) => new URL(read(path, resource).path, 'https://api.example.com').searchParams;
const of = (name: string) => ({ context: { service: { name } } });

describe('Tsuga', () => {
  it("puts its service before the agent's query, and its times in seconds", () => {
    const query = sent('/logs?query=level:ERROR&from=1767225600000&to=1767229200000&fields=message');

    expect(read('/logs').path).toMatch(/^\/v1\/logs\/search\?/);
    expect(query.get('query')).toBe('context.service.name:checkout level:ERROR');
    expect([query.get('from'), query.get('to'), query.get('maxResults')]).toEqual(['1767225600', '1767229200', '50']);
    expect(query.getAll('fields')).toEqual(['context.service.name', 'message']);
  });

  it('keeps an OR inside its service, and takes no parentheses', () => {
    expect(sent('/logs?query=level:ERROR OR level:WARN').get('query')).toBe('context.service.name:checkout AND (level:ERROR OR level:WARN)');
    for (const path of ['/logs', '/traces', '/logs/patterns', '/series']) expect(() => read(`${path}?query=a) OR (b`)).toThrow('sin paréntesis');
  });

  it('gives back only what is of its service', () => {
    const logs = [
      { timestamp: 0, level: 'ERROR', message: 'sin saldo', ...of('checkout') },
      { timestamp: 0, message: 'otro', ...of('pagos') },
      { message: 'nadie' },
    ];

    expect(read('/logs').shape!({ data: { logs } }, {})).toEqual([{ at: '1970-01-01T00:00:00.000Z', level: 'ERROR', message: 'sin saldo', ...of('checkout') }]);
  });

  it('says of the other services in a trace only how long they took', () => {
    const { path, shape } = read('/traces/0af7651916cd43dd8448eb211c80319c');
    const spans = [
      { span_id: 'a', duration: 9, ...of('checkout') },
      { span_id: 'b', duration: 7, span_attributes: { 'db.statement': 'select' }, ...of('pagos') },
    ];

    expect(path).toContain('traceId=0af7651916cd43dd8448eb211c80319c');
    expect(shape!({ data: { spans } }, {})).toEqual({ spans: [{ span_id: 'a', duration: 9, ...of('checkout') }], others: [{ service: 'pagos', duration: 7 }] });
    expect(() => shape!({ data: { spans: spans.slice(1) } }, {})).toThrow('no existe');
  });

  it('asks for a number in time, in its service and its cluster', () => {
    const { path, body } = read(
      '/series?source=metrics&aggregate=p95&field=http.server.request.duration&groupBy=context.env&from=1767225600000&to=1767229200000',
      'checkout@c-1',
    );

    expect(path).toBe('/v2/aggregation/multi-query/timeseries?clusterId=c-1');
    expect(body).toEqual({
      timeRange: { from: 1767225600000, to: 1767229200000 },
      dataSource: 'metrics',
      aggregationWindow: '1m',
      queries: [{ aggregate: { type: 'percentile', percentile: 95, field: 'http.server.request.duration' }, filter: 'context.service.name:checkout' }],
      groupBy: [{ fields: ['context.env'], limit: 10 }],
    });
  });

  it('gives back each series with its times', () => {
    const json = { data: { timestamps: [0, 60_000], series: [{ group: { env: 'prod' }, values: [{ q1: 3 }, { q1: null }] }] } };

    expect(read('/series').shape!(json, {})).toMatchObject({
      times: ['1970-01-01T00:00:00.000Z', '1970-01-01T00:01:00.000Z'],
      series: [{ group: { env: 'prod' }, values: [3, null] }],
    });
  });

  it('asks for the grouped errors of its service', () => {
    expect(read('/issues?state=open&search=Type', 'checkout@c-1').body).toMatchObject({
      clusterId: 'c-1',
      filters: { services: { values: ['checkout'] }, states: { values: ['open'] }, searchQuery: { value: 'Type' } },
    });
  });

  it('reads its manual', () => {
    expect(read('/docs?search=query syntax').path).toBe('/v1/docs/search?query=query+syntax');
    expect(read('/docs/explore/query-syntax').path).toBe('/v1/docs?path=explore%2Fquery-syntax');
  });

  it.each([
    '/users',
    '/dashboards',
    '/logs?clusterId=otro',
    '/logs?fields=a b',
    '/logs?from=ayer',
    '/logs?from=now&to=now-1h',
    '/issues?state=x',
    '/series?source=rum',
    '/series?aggregate=delete',
    '/series?aggregate=average',
    '/traces/x',
    '/docs',
  ])('refuses %s', (path) => {
    expect(() => read(path)).toThrow();
  });

  it('lists its services, with the cluster only when there are several', async () => {
    const json =
      (clusters: string[]): ToolJson =>
      async (path, body) =>
        path === '/v1/clusters'
          ? { data: clusters.map((id) => ({ id })) }
          : {
              data: [
                { serviceName: 'web' },
                { serviceName: 'web' },
                { serviceName: (body as { clusterId?: string }).clusterId === 'c-2' ? 'pagos' : 'con espacio' },
              ],
            };

    expect(await tsuga.probe(json(['c-1']))).toEqual(['web']);
    expect(await tsuga.probe(json(['c-1', 'c-2']))).toEqual(['pagos@c-2', 'web@c-1', 'web@c-2']);
  });
});
