import { posix } from 'node:path';
import { parse } from 'yaml';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { databaseCheck } from './seed-steps.js';
import { HEALTHCHECK, type ComposeFiles, type FoundService } from '@ui/app-file/types.js';

// The compose files of a repo, read from its base branch without Docker:
// what the form offers. Only what's committed, never a checkout an agent can
// write.

// Compose files by their name, in any folder: `docker-compose.dev.yml`,
// `infra/compose.yaml`.
const COMPOSE_NAME = /^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/;
const FILES_MAX = 20;
const MAX_BUFFER = 10 * 1024 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const strings = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((name): name is string => typeof name === 'string') : []);

const profilesOf = (service: unknown): string[] => (isObject(service) ? strings(service.profiles) : []);

// What Docker brings up with a service. One it can do without (`required:
// false`) comes only if it has no profile or shares one with it.
function dependsOn(service: Record<string, unknown>, all: Record<string, unknown>): string[] {
  const raw = service.depends_on;
  if (!isObject(raw)) return strings(raw);

  const mine = profilesOf(service);

  return Object.entries(raw).flatMap(([name, how]) => {
    const theirs = profilesOf(all[name]);
    const comes = !isObject(how) || how.required !== false || theirs.length === 0 || theirs.some((profile) => mine.includes(profile));

    return comes ? [name] : [];
  });
}

function checkOf(service: Record<string, unknown>, image: string): string | null {
  const health = service.healthcheck;
  if (isObject(health) && health.disable !== true) return HEALTHCHECK;

  return databaseCheck(image);
}

// The services of a compose file's text; null when it isn't one.
export function servicesIn(text: string): FoundService[] | null {
  let parsed: unknown;
  try {
    parsed = parse(text, { merge: true, logLevel: 'silent' });
  } catch {
    return null;
  }
  if (!isObject(parsed) || !isObject(parsed.services)) return null;

  const all = parsed.services;

  return Object.entries(all).flatMap(([name, service]): FoundService[] => {
    if (!isObject(service)) return [];

    const image = typeof service.image === 'string' ? service.image : '';
    const needs = dependsOn(service, all);
    const profiles = profilesOf(service);

    return [{ name, image, check: checkOf(service, image), ...(needs.length ? { dependsOn: needs } : {}), ...(profiles.length ? { profiles } : {}) }];
  });
}

export async function composeFilesOf(entry: RepoEntry): Promise<ComposeFiles> {
  const ref = entry.worktreeBaseRef ?? config.worktreeBaseRef;
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: entry.productRepoPath, maxBuffer: MAX_BUFFER })).stdout;

  const names = (await git(['ls-tree', '-r', '-z', '--name-only', ref]))
    .split('\0')
    .filter((path) => COMPOSE_NAME.test(posix.basename(path)))
    // The closest to the root first, which is where the one for development is.
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, FILES_MAX);

  const read = await Promise.all(
    names.map(async (name) => {
      const services = servicesIn(await git(['show', `${ref}:${name}`]));

      return services ? [[name, services] as const] : [];
    }),
  );

  return Object.fromEntries(read.flat());
}
