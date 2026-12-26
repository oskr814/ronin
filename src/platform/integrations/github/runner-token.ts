import { config } from '@platform/config/config.js';
import { mintReadToken } from './read-token.js';

// What git brings the code with on another machine (#1340). With a GitHub App,
// the workspace's own or ronin's for reading, a token of an hour that only
// reads that repo; without one, the personal token. The agent never gets it: it
// reads GitHub through ronin's actions, as in the central node.

// In the repo's context (withActiveRepo): config.githubToken is its workspace's.
export async function runnerGitToken(repo: string): Promise<string> {
  const token = (await mintReadToken(repo)) ?? config.githubToken;
  if (!token) throw new Error(`no hay una credencial de GitHub para ${repo}`);

  return token;
}
