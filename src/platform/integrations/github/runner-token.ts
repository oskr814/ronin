import { mintReadToken } from './read-token.js';

// What git brings the code with on another machine (#1340): a token of an
// hour that only reads that repo, minted by a GitHub App, the workspace's own
// or ronin's for reading. Without one, nothing: ronin's own token writes in
// every repo it reaches, and whoever has the machine could keep it. The agent
// never gets it: it reads GitHub through ronin's actions, as in the central node.

export class NoRunnerTokenError extends Error {}

export async function runnerGitToken(repo: string): Promise<string> {
  const token = await mintReadToken(repo);
  if (!token) throw new NoRunnerTokenError('hace falta una GitHub App para darle un token que solo lea el repositorio');

  return token;
}
