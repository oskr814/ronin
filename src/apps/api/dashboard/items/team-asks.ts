import { log } from '@platform/logger.js';
import type { CodeIntegration, ProjectRef } from '@platform/integrations/contract/code.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';

// The reviews asked of a team someone is in. The list of open pull requests
// says that one waits for a team and not which, since a team's name needs a
// permission the token may not have: the integration is asked which ones wait
// for that person, by name or through a team. Only when there's one of a
// team, and in the background: the snapshot takes what's known, and the next
// one brings the rest.

const TTL_MS = 60_000;

interface Known {
  at: number;
  ids: Set<string>;
  reading: boolean;
}

const known = new Map<string, Known>();

export function forgetTeamAsks(): void {
  known.clear();
}

async function read(login: string, repos: string[]): Promise<Set<string>> {
  // One question for each connection, whatever its repos.
  const connections = new Map<string, { code: CodeIntegration; projects: ProjectRef[] }>();
  for (const repo of repos) {
    const { connectionId, code, project } = await codeOf(repo);
    const one = connections.get(connectionId) ?? { code, projects: [] };
    one.projects.push(project);
    connections.set(connectionId, one);
  }

  const found = await Promise.all([...connections.values()].map(async ({ code, projects }) => (await code.askedOf?.(projects, login)) ?? []));

  return new Set(found.flat().map(({ repo, number }) => `${repo.toLowerCase()}#${number}`));
}

// The pull requests known to wait for them, as `<repo>#<number>` in lowercase.
export function askedOf(login: string, repos: string[], now = Date.now()): Set<string> {
  if (!repos.length) return new Set();

  const key = [login.toLowerCase(), ...[...repos].sort()].join(' ');
  const last = known.get(key) ?? { at: 0, ids: new Set<string>(), reading: false };
  if (!last.reading && now - last.at >= TTL_MS) {
    known.set(key, { ...last, reading: true });
    read(login, repos).then(
      (ids) => known.set(key, { at: Date.now(), ids, reading: false }),
      (error: unknown) => {
        log.error('reviews: no se pudo leer cuáles le tocan a un equipo', error);
        known.set(key, { ...last, at: Date.now(), reading: false });
      },
    );
  }

  return last.ids;
}
