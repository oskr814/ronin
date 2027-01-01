import { queryOf, unknownPath, type AskedPath, type ToolKind, type ToolRead } from './kind.js';

// Jenkins (#1670): the builds of one job, the end of their log and the tests
// that failed. The resource is the job as its folders name it (`tienda/main`);
// one with jobs inside (a folder, a job per branch) has those too. The fields
// are ronin's: a build's parameters may carry a secret, and aren't read.

const LOG_TAIL = 30_000;
const BUILD = 'number,result,building,timestamp,duration,displayName,changeSets[items[commitId,msg]]';
const MAX_BUILDS = 50;

// tone: keep, the agent reads it.
const GUIDE = [
  'Rutas: `/` (el job y sus últimos builds), `/builds?limit=20`, `/builds/<número>` (también `lastBuild`, `lastFailedBuild` y `lastSuccessfulBuild`),',
  '`/builds/<número>/log` (el final de su log) y `/builds/<número>/tests` (las pruebas que fallaron, con su mensaje).',
  'Si el job tiene otros adentro, como uno por rama, `/jobs` los lista y `/jobs/<nombre>/…` tiene las mismas rutas, con el nombre como sale en esa lista.',
].join(' ');

const WHICH = /^(\d+|lastBuild|lastFailedBuild|lastSuccessfulBuild|lastCompletedBuild)$/;

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);

// A branch's job has its slash written as %2F in its very name.
const step = (name: string) => `/job/${encodeURIComponent(name.replaceAll('/', '%2F'))}`;
const api = (job: string, tree: string) => `${job}/api/json?tree=${encodeURIComponent(tree)}`;

function read(resource: string, { parts, query }: AskedPath): ToolRead {
  let job = resource.split('/').map(step).join('');
  let left = parts;
  while (left[0] === 'jobs' && left.length > 1) {
    job += step(left[1]!);
    left = left.slice(2);
  }

  const [what, which, inside, ...rest] = left;
  if (rest.length) throw unknownPath(GUIDE);

  if (what === 'builds' && which === undefined) {
    queryOf(query, ['limit']);
    const limit = Math.min(Math.max(Number(query.get('limit')) || 20, 1), MAX_BUILDS);

    return { path: api(job, `builds[${BUILD}]{0,${limit}}`), shape: dated };
  }

  queryOf(query, []);
  if (what === undefined) return { path: api(job, `name,description,healthReport[description],builds[${BUILD}]{0,10},jobs[name]{0,200}`), shape: dated };
  if (what === 'jobs' && which === undefined) return { path: api(job, 'jobs[name,lastBuild[number,result,timestamp]]{0,200}'), shape: dated };
  if (what === 'builds' && WHICH.test(which ?? '')) {
    const build = `${job}/${which}`;
    if (inside === undefined) return { path: api(build, BUILD), shape: dated };
    if (inside === 'log') return { path: `${build}/consoleText`, tail: LOG_TAIL };
    if (inside === 'tests')
      return {
        path: api(`${build}/testReport`, 'failCount,passCount,skipCount,suites[cases[className,name,status,errorDetails,errorStackTrace]]'),
        shape: failedOnes,
      };
  }

  throw unknownPath(GUIDE);
}

// Its milliseconds as a date, and without the class it names everywhere.
function dated(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dated);
  if (!isJson(value)) return value;

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, inner]) => {
      if (key === '_class') return [];
      if (key === 'timestamp' && typeof inner === 'number') return [['startedAt', new Date(inner).toISOString()]];

      return [[key, dated(inner)]];
    }),
  );
}

const MAX_TRACE = 4_000;
const MAX_FAILED = 100;

function failedOnes(json: unknown): unknown {
  const report = isJson(json) ? json : {};
  const failed = listOf(report.suites)
    .flatMap((suite) => listOf(suite.cases))
    .filter((test) => test.status === 'FAILED' || test.status === 'REGRESSION');

  return {
    failed: report.failCount ?? failed.length,
    passed: report.passCount ?? null,
    skipped: report.skipCount ?? null,
    tests: failed.slice(0, MAX_FAILED).map((test) => ({
      name: [test.className, test.name].filter(Boolean).join(' › '),
      error: typeof test.errorDetails === 'string' ? test.errorDetails.slice(0, MAX_TRACE) : null,
      trace: typeof test.errorStackTrace === 'string' ? test.errorStackTrace.slice(0, MAX_TRACE) : null,
    })),
  };
}

// The jobs, each by its folders: three levels, what a tree asked once gives.
function names(json: unknown, above = ''): string[] {
  return listOf(isJson(json) ? json.jobs : null).flatMap((job) => {
    if (typeof job.name !== 'string') return [];
    const name = `${above}${job.name}`;

    return [name, ...names(job, `${name}/`)];
  });
}

export const jenkins: ToolKind = {
  id: 'jenkins',
  resource: { valid: (given) => given.length <= 500 && given.split('/').every((part) => part !== '' && part !== '.' && part !== '..') },
  guide: GUIDE,
  probe: async (json) => names(await json(`/api/json?tree=${encodeURIComponent('jobs[name,jobs[name,jobs[name]]]')}`)).sort(),
  read,
};
