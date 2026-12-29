import type { AppDefinition, AppSeed, AppStep } from './types.js';

// The manifest's `seed` among the steps (#1586). Bringing the app up, the
// `compose` step becomes three: the services that hold the data, the seed,
// and the rest of the stack, so nothing of the app runs on a base that isn't
// ready. What the seed needs installed goes before `compose`, or in its
// `after`.

export const SEED_STEP = 'seed';
export const DATA_STEP = 'compose (datos)';

type Seeded = Pick<AppDefinition, 'steps' | 'seed'>;

const isCompose = (step: AppStep) => 'compose' in step;

// The steps that bring it up. `services`: the ones that hold its data.
export function upSteps(app: Seeded, services: string[]): AppStep[] {
  const { seed, steps } = app;
  if (!seed) return steps;

  return steps.flatMap((step): AppStep[] => {
    if (!('compose' in step)) return [step];

    const data: AppStep = { compose: 'up', services, ...(step.after ? { after: step.after } : {}) };
    const own: AppSeed = { ...seed, ...(seed.after ? { after: [DATA_STEP, ...seed.after.filter((name) => name !== 'compose')] } : {}) };
    const rest: AppStep = { ...step, ...(step.after ? { after: [...step.after, SEED_STEP] } : {}) };

    return [data, own, rest];
  });
}

// A step that loads the base data.
export const isData = (step: AppStep): boolean => 'run' in step && (step.data === true || step.name === SEED_STEP);

// Whether the app says how its base data is made.
export const hasBaseData = (app: Seeded): boolean => app.seed !== undefined || app.steps.some(isData);

// The steps of an app already up, for the ones that run again: the seed is
// one more, after the stack, and may have its `rerunOn`.
export function liveSteps(app: Seeded): AppStep[] {
  const { seed } = app;

  return seed ? app.steps.flatMap((step): AppStep[] => (isCompose(step) ? [step, seed] : [step])) : app.steps;
}

interface ComposeService {
  image?: string;
  healthcheck?: { disable?: boolean };
}

// The databases ronin knows by their image, and how each says it answers.
// Over TCP: the first start of some runs a temporary server on the socket.
const DATABASES: Array<{ image: RegExp; ready: string }> = [
  {
    image: /(^|\/)(postgres|postgis|pgvector|timescaledb|timescaledb-ha)(:|@|$)/,
    ready: 'pg_isready -h 127.0.0.1 -U "$${POSTGRES_USER:-postgres}" -d "$${POSTGRES_DB:-$${POSTGRES_USER:-postgres}}"',
  },
  { image: /(^|\/)mysql(:|@|$)/, ready: 'mysqladmin ping -h 127.0.0.1 --silent' },
  { image: /(^|\/)mariadb(:|@|$)/, ready: 'mariadb-admin ping -h 127.0.0.1 --silent || mysqladmin ping -h 127.0.0.1 --silent' },
  { image: /(^|\/)mongo(:|@|$)/, ready: 'mongosh --quiet --eval 1 || mongo --quiet --eval 1' },
  // Nothing in it to ask with: its compose has to bring its own healthcheck.
  { image: /(^|\/)mssql\/server(:|@|$)/, ready: '' },
];

const databaseOf = (service: ComposeService) => DATABASES.find(({ image }) => image.test(service.image ?? ''));

// The program that says whether a known database answers, to name it; null
// for an image ronin has no check for.
export const databaseCheck = (image: string): string | null => databaseOf({ image })?.ready.split(' ')[0] || null;

// The databases among some services, by their image.
export const databasesIn = (services: Record<string, ComposeService>): string[] => Object.keys(services).filter((name) => databaseOf(services[name]!));

// The services of the stack that hold the base data.
export function dataServices(seed: AppSeed, services: Record<string, ComposeService>): string[] {
  const missing = seed.services?.find((name) => !(name in services));
  if (missing) throw new Error(`seed.services: el compose de la aplicación no tiene "${missing}"; tiene: ${Object.keys(services).join(', ')}`);
  if (seed.services) return seed.services;

  const found = databasesIn(services);
  if (found.length === 0) throw new Error('seed: no se reconoce la base de datos entre los servicios del compose; hay que nombrarla en seed.services');

  return found;
}

// A data service whose compose doesn't say when it answers gets the check of
// its database: the seed runs as soon as `up --wait` is back.
export function withDatabaseHealth<T extends { services?: Record<string, ComposeService> }>(config: T, names: string[]): T {
  const services = Object.fromEntries(
    Object.entries(config.services ?? {}).map(([name, service]) => {
      const ready = names.includes(name) && !service.healthcheck ? databaseOf(service)?.ready : undefined;
      if (!ready) return [name, service];

      const healthcheck = { test: ['CMD-SHELL', ready], interval: '1s', timeout: '5s', retries: 120 };

      return [name, { ...service, healthcheck }];
    }),
  );

  return { ...config, services };
}
