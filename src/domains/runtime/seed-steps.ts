import type { AppDefinition, AppStep } from './types.js';

// The base data of an app (#1586): the commands that load it, and the
// databases that hold it.

// A step that loads the base data.
export const isData = (step: AppStep): boolean => 'run' in step && step.data === true;

// Whether the app says how its base data is made.
export const hasBaseData = (app: Pick<AppDefinition, 'steps'>): boolean => app.steps.some(isData);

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
