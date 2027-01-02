import { describe, expect, it } from 'vitest';
import { askedPath, type ToolJson } from './kind.js';
import { sonarqube } from './sonarqube.js';

// What may be read of SonarQube (#1671): one project's analysis.

const KEY = 'northwind_shoppingcart';
const read = (path: string) => sonarqube.read(KEY, askedPath(path));
const sent = (path: string) => Object.fromEntries(new URL(read(path).path, 'https://sonar.example.com').searchParams);

describe('SonarQube', () => {
  it("asks for its project's open findings, by both names of the parameter", () => {
    expect(read('/issues').path).toMatch(/^\/api\/issues\/search\?/);
    expect(sent('/issues?pullRequest=12&ps=9999')).toEqual({ components: KEY, componentKeys: KEY, pullRequest: '12', ps: '200', resolved: 'false' });
    expect(sent('/issues?file=src/total.ts&resolved=true')).toMatchObject({ components: `${KEY}:src/total.ts`, resolved: 'true' });
  });

  it('says each with its file and line, without people nor what is of another project', () => {
    const issue = {
      key: 'a',
      project: KEY,
      component: `${KEY}:src/total.ts`,
      line: 48,
      message: 'Se usa antes de comprobar',
      author: 'persona@gmail.com',
      assignee: 'ana',
    };
    const json = { paging: { total: 2, pageIndex: 1 }, issues: [issue, { ...issue, project: 'otro' }] };

    expect(read('/issues').shape!(json, {})).toEqual({
      total: 2,
      page: 1,
      issues: [{ file: 'src/total.ts', key: 'a', line: 48, message: 'Se usa antes de comprobar' }],
    });
  });

  it('reads its measures, those of new code too, and the worst files', () => {
    const json = {
      component: {
        measures: [
          { metric: 'coverage', value: '61.2' },
          { metric: 'new_coverage', period: { value: '12.0' } },
        ],
      },
    };

    expect(read('/measures').shape!(json, {})).toEqual({ coverage: '61.2', new_coverage: '12.0' });
    expect(sent('/files')).toMatchObject({ component: KEY, metricKeys: 'coverage', metricSort: 'coverage', qualifiers: 'FIL' });
  });

  it.each([
    '/users',
    '/issues/a',
    '/issues?componentKeys=otro',
    '/issues?components=otro',
    '/issues?file=a,otro',
    '/issues?author=persona',
    '/measures?component=otro',
    '/measures?metrics=a%26component=otro',
    '/files?metric=a,b',
    '/quality-gate?projectKey=otro',
    '/hotspots?project=otro',
    '/branches?project=otro',
  ])('refuses %s', (path) => {
    expect(() => read(path)).toThrow();
  });

  it('lists the projects of a server, and those of each organization of the cloud', async () => {
    const server: ToolJson = async (path) => {
      if (path.includes('organizations')) throw new Error('404');

      return { components: [{ key: 'b' }, { key: 'a' }] };
    };
    const cloud: ToolJson = async (path) =>
      path.includes('/organizations/')
        ? { organizations: [{ key: 'northwind' }] }
        : { components: path.endsWith('organization=northwind') ? [{ key: 'web' }] : [] };

    expect(await sonarqube.probe(server)).toEqual(['a', 'b']);
    expect(await sonarqube.probe(cloud)).toEqual(['web']);
  });
});
