import { loadRepos } from '@platform/config/repos.js';
import { readGithub, type GithubAsk } from '@platform/actions/github-read.js';
import { useTool, type ToolAsk } from '@platform/tools/use.js';
import { teamAccess } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';

// GitHub as the chat's agent reads it (#1652): only the repositories who wrote
// the message sees in ronin now, whatever its credential opens. By the
// session itself, not the API: what comes back may be big, and isn't kept.
export async function readGithubAs(login: string, asked: GithubAsk): Promise<{ raw: string }> {
  const repos = await visibleRepos(await teamAccess({ login }, await loadRepos()));

  return readGithub(asked, async (repo) => repos.find((r) => r.productRepo.toLowerCase() === repo.toLowerCase())?.productRepo ?? null);
}

// And the tools of those repositories (#1670), as whoever wrote the message.
export async function readToolAs(login: string, asked: ToolAsk & { repo?: string }, at: string, item: string | null): Promise<object> {
  const repos = await visibleRepos(await teamAccess({ login }, await loadRepos()));

  return useTool(asked, { repos: repos.map((r) => r.productRepo), at, login, item });
}
