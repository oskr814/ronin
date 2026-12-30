import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { Remembered } from '@platform/cache/remembered.js';
import { appConfigOf, botLogin } from '@platform/integrations/github/app.js';
import { githubFetch } from '@platform/integrations/github/rest.js';
import { codeCredential, connectionRow, openCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { checkJiraOf, jiraScopeOf } from './jira.js';
import { jiraTypes } from './jira-settings.js';
import { checkLinearOf, scopeOf as linearScopeOf } from './linear.js';
import { SettingsError } from './settings.js';
import { trackerStates } from './tracker-states.js';
import { trackerTypes } from './tracker-types.js';

// Whether a workspace's integrations answer, asked apart from its page
// (integrations.ts): the page shows what the database has at once, asks for
// this behind, and reads itself again when it's done. What each one answers
// is remembered for a minute, and the last answer for as long as the server runs.

export interface GithubCheck {
  ok: boolean;
  login?: string;
  expires?: string;
  error?: string;
  // A fine-grained token (#1438): GitHub's API of checks doesn't take it.
  fineGrained?: boolean;
  // A classic token without the `repo` scope, which it needs.
  missingScope?: boolean;
  // The REST quota of the token, from the same answer.
  rate?: { remaining: number; limit: number; resetAt: string };
}

// The token against GitHub: who it is, when it expires and how much quota it
// has left, in one call.
export async function checkGithub(token: string): Promise<GithubCheck> {
  try {
    const response = await githubFetch('/user', { token });
    if (!response.ok) return { ok: false, error: response.status === 401 ? 'GitHub no reconoce el token' : `GitHub respondió ${response.status}` };
    const header = (name: string) => response.headers.get(name);
    const expires = header('github-authentication-token-expiration');
    // Only a token with scopes says them: a fine-grained one has no such header.
    const scopes = header('x-oauth-scopes');
    const missingScope = scopes !== null && !scopes.split(',').some((s) => s.trim() === 'repo');
    const [remaining, limit, reset] = [header('x-ratelimit-remaining'), header('x-ratelimit-limit'), header('x-ratelimit-reset')].map(Number);
    return {
      ok: true,
      login: ((await response.json()) as { login?: string }).login,
      ...(expires ? { expires } : {}),
      ...(token.startsWith('github_pat_') ? { fineGrained: true } : {}),
      ...(missingScope ? { missingScope } : {}),
      ...(Number.isFinite(remaining) && Number.isFinite(limit) && Number.isFinite(reset) && limit > 0
        ? { rate: { remaining, limit, resetAt: new Date(reset * 1000).toISOString() } }
        : {}),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

// An installation's token (#610): it answers for the repos it covers; its
// account is the App's bot.
async function checkGithubApp(token: string, login: string): Promise<GithubCheck> {
  try {
    const response = await githubFetch('/installation/repositories?per_page=1', { token });
    if (!response.ok) return { ok: false, error: `GitHub respondió ${response.status}` };
    const header = (name: string) => Number(response.headers.get(name));
    const [remaining, limit, reset] = [header('x-ratelimit-remaining'), header('x-ratelimit-limit'), header('x-ratelimit-reset')];
    return {
      ok: true,
      login,
      ...(Number.isFinite(remaining) && Number.isFinite(limit) && Number.isFinite(reset) && limit > 0
        ? { rate: { remaining, limit, resetAt: new Date(reset * 1000).toISOString() } }
        : {}),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

const githubChecks = new Remembered<GithubCheck>(60_000);

type CodeRow = NonNullable<Awaited<ReturnType<typeof connectionRow>>>;

// What GitHub last said of the connection, with the credential it has now.
export const lastGithubCheck = (code: CodeRow): GithubCheck | null => githubChecks.last(code.id, code.credential_sealed ?? '')?.value ?? null;

async function askGithub(code: CodeRow): Promise<GithubCheck> {
  if (code.credential_kind !== 'app') return checkGithub(openCredential(code.credential_sealed, config.connectionsKey) ?? '');

  // With ronin's GitHub App (#610), its installation's token; it has no GET /user.
  const app = appConfigOf(code.config);
  const token = await codeCredential(getDb(), config.connectionsKey).catch(() => null);

  return app && token ? checkGithubApp(token, botLogin(app.slug)) : { ok: false, error: 'GitHub no da un token a la instalación de la App' };
}

export type CheckedIntegration = 'github' | 'linear' | 'jira';

async function checkCode(db: Querier, connectionId: string | null, fresh: boolean): Promise<void> {
  const code = await connectionRow(db, connectionId);
  const has = code && (code.credential_kind === 'app' ? code.credential_sealed : openCredential(code.credential_sealed, config.connectionsKey));
  if (!code || code.integration !== 'github' || !has) return;

  await githubChecks.get(code.id, () => askGithub(code), { of: code.credential_sealed ?? '', fresh });
}

// Asks the workspace's integrations, or `only` one of them, at the same time:
// whether they answer, and what their pages choose from (the teams, the
// projects, the types and the statuses). One that fails doesn't stop the others.
export async function checkIntegrations(
  slug: string | null | undefined,
  { only, fresh = false }: { only?: CheckedIntegration; fresh?: boolean } = {},
): Promise<void> {
  const db = getDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) {
    if (slug) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
    return;
  }

  const linear = linearScopeOf(workspace.issues_scope);
  const jira = jiraScopeOf(workspace.issues_scope);
  const asks: Record<CheckedIntegration, () => Array<Promise<unknown>>> = {
    github: () => [checkCode(db, workspace.code_connection_id, fresh)],
    linear: () => [checkLinearOf(db, workspace, fresh), ...(linear ? [trackerStates(db, 'linear', linear.connectionId, linear.teamId)] : [])],
    jira: () => [
      checkJiraOf(db, workspace, fresh),
      ...(jira
        ? [
            jiraTypes(db, jira.connectionId, jira.projectKey),
            trackerStates(db, 'jira', jira.connectionId, jira.projectKey),
            trackerTypes(db, 'jira', workspace),
          ]
        : []),
    ],
  };
  const which = only ? [only] : (Object.keys(asks) as CheckedIntegration[]);

  const done = await Promise.allSettled(which.flatMap((name) => asks[name]()));
  for (const one of done) if (one.status === 'rejected') log.error(`integraciones: no se pudo comprobar una de ${workspace.slug}`, one.reason);
}
