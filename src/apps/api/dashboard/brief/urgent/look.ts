import { config, defaultGithubToken } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { probeMain, type MainState } from '@platform/integrations/github/main-branch.js';
import { identityOf } from '@platform/integrations/registry/identities.js';
import { log } from '@platform/logger.js';
import type { ToolKindId } from '@platform/tools/kind.js';
import { toolsOf, type RepoTool } from '@platform/tools/store.js';
import { useTool } from '@platform/tools/use.js';
import { MAIN, sourcesOff } from '@domains/chat/brief/following.js';
import { keepSignals, type Seen } from '@domains/chat/brief/signals.js';
import { ofGrafana, ofMain, ofSentry, ofTsuga } from './readings.js';

// A look at a workspace without an agent (#961): a query or two for each
// repository and each of its tools, every few minutes. What's urgent is kept,
// to be told to whoever wants it. What doesn't answer is looked at next time.

export interface LookDeps {
  main: (repo: string) => Promise<MainState>;
  // What a path of a tool answers, for a repository's own resource.
  ask: (repo: string, tool: string, path: string) => Promise<unknown>;
}

const clientOf = (repo: string) => new GithubClient({ token: identityOf(repo)?.token || defaultGithubToken(), baseUrl: config.githubApiUrl });

export const LOOK: LookDeps = {
  main: (repo) => probeMain(clientOf(repo), repo),
  ask: async (repo, tool, path) => {
    const answer = (await useTool({ tool, path, repo }, { repos: [repo], at: repo, login: null, item: null, quiet: true })) as { raw?: string };

    return JSON.parse(answer.raw ?? 'null') as unknown;
  },
};

// The ones with something urgent to say. Each tool's own errors or alerts, only of what the repository has in it.
const READ: Partial<Record<ToolKindId, (repo: string, slug: string, ask: (path: string) => Promise<unknown>, now: number) => Promise<Seen[]>>> = {
  sentry: async (repo, slug, ask) => ofSentry(repo, slug, await ask('/issues?query=is:unresolved&statsPeriod=24h&limit=50')),
  tsuga: async (repo, slug, ask) => {
    const hour = await ask('/issues?state=open&from=now-1h&limit=50');

    return Array.isArray(hour) && hour.length ? ofTsuga(repo, slug, hour, await ask('/issues?state=open&from=now-1d&limit=200')) : [];
  },
  grafana: async (repo, slug, ask, now) => ofGrafana(repo, slug, await ask('/alerts'), now),
};

const looksAt = (tool: RepoTool, off: Set<string>) => Boolean(READ[tool.kind] && tool.resource && !tool.paused && !off.has(tool.id));

export async function lookAt(db: Db, workspaceId: string, repos: readonly string[], deps: LookDeps = LOOK, now = Date.now()): Promise<void> {
  const off = await sourcesOff(db, workspaceId);
  const seen: Seen[] = [];
  const over: Array<Pick<Seen, 'repo' | 'key'>> = [];
  const quietly = (what: string, run: () => Promise<void>) =>
    run().catch((error: unknown) => log.error(`resumen: no se pudo mirar ${what}: ${error instanceof Error ? error.message : String(error)}`));

  const tools = (await toolsOf(repos, db)).filter((tool) => looksAt(tool, off));
  await Promise.all([
    ...(off.has(MAIN) ? [] : repos).map((repo) =>
      quietly(`la rama principal de ${repo}`, async () => {
        const main = ofMain(repo, await deps.main(repo), now);
        seen.push(...main.seen);
        if (main.over) over.push({ repo, key: MAIN });
      }),
    ),
    ...tools.map(({ repo, slug, kind }) =>
      quietly(`${slug} de ${repo}`, async () => {
        seen.push(...(await READ[kind]!(repo, slug, (path) => deps.ask(repo, slug, path), now)));
      }),
    ),
  ]);

  await keepSignals(db, workspaceId, seen, over);
}
