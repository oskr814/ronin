import { readFile } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { connectionRow, githubConnection, openCredential, workspaceOf } from '../registry/credentials.js';
import { appConfigOf, appJwt, appSecretsOf, mintInstallationToken } from './app.js';
import { githubFetch, parseRepo } from './rest.js';

export { appJwt };

// A token that only reads (#257): what a runner on another machine brings the
// code with (runner-token.ts). Minted by a GitHub App, limited to one repo, gone
// in an hour: the workspace's own, when ronin works as one there, or else the
// one of .env, only for reading. An agent never gets it, nor any other: it reads
// GitHub through ronin's actions (platform/actions/run-reads.ts). Not part of
// the code contract (#970).

export const READ_PERMISSIONS = {
  contents: 'read',
  pull_requests: 'read',
  issues: 'read',
  metadata: 'read',
  checks: 'read',
  actions: 'read',
  statuses: 'read',
} as const;

export class ReadTokenError extends Error {}

export function readTokenConfigured(): boolean {
  return Boolean(config.githubApp.appId && config.githubApp.privateKeyPath);
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new ReadTokenError(`${what}: GitHub respondió ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

// Whether a workspace's runners could get one, for its page in Ajustes.
export async function hasReadApp(codeConnectionId: string | null, db = getDb()): Promise<boolean> {
  if (readTokenConfigured()) return true;
  const connection = (await connectionRow(db, codeConnectionId)) ?? (await githubConnection(db));

  return connection?.integration === 'github' && connection.credential_kind === 'app';
}

// Null without an App. Throws when there is one but the token can't be had: the
// run waits for the next try rather than go with the write token.
export async function mintReadToken(repo: string): Promise<string | null> {
  return (await fromWorkspaceApp(repo)) ?? (await fromReadApp(repo));
}

async function fromWorkspaceApp(repo: string): Promise<string | null> {
  const db = getDb();
  const connection = (await connectionRow(db, (await workspaceOf(db, repo))?.code_connection_id ?? null)) ?? (await githubConnection(db));
  if (connection?.integration !== 'github' || connection.credential_kind !== 'app') return null;

  const app = appConfigOf(connection.config);
  const secrets = appSecretsOf(openCredential(connection.credential_sealed, config.connectionsKey) ?? '');
  if (!app || !secrets) throw new ReadTokenError(`no se pudo abrir la GitHub App de ${repo}`);

  try {
    return (await mintInstallationToken(app, secrets.privateKey, { only: { repositories: [parseRepo(repo).name], permissions: READ_PERMISSIONS } })).token;
  } catch (error) {
    throw new ReadTokenError(`no se pudo crear el token de lectura de ${repo}: ${(error as Error).message}`, { cause: error });
  }
}

async function fromReadApp(repo: string): Promise<string | null> {
  if (!readTokenConfigured()) return null;

  const { owner, name } = parseRepo(repo);
  const jwt = appJwt(config.githubApp.appId, await readFile(config.githubApp.privateKeyPath, 'utf8'));
  const installation = await json<{ id: number }>(
    await githubFetch(`/repos/${owner}/${name}/installation`, { token: jwt }),
    `no se pudo leer la instalación de la GitHub App en ${repo}`,
  );
  const minted = await json<{ token: string }>(
    await githubFetch(`/app/installations/${installation.id}/access_tokens`, {
      token: jwt,
      method: 'POST',
      body: { repositories: [name], permissions: READ_PERMISSIONS },
    }),
    `no se pudo crear el token de lectura de ${repo}`,
  );
  return minted.token;
}
