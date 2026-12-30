import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { hasWorked } from './first-steps.js';
import { applyGithubToken, forgetGithubApp, forgetGithubCredential, useTokenLogin } from '@platform/integrations/registry/boot.js';
import { workspacesChanged } from '@platform/integrations/registry/workspace-changes.js';
import {
  githubConnection,
  clearGithubCredential,
  connectionRow,
  openCredential,
  readinessBySlug,
  setGithubToken,
  workspaceBySlug,
  type Querier,
} from '@platform/integrations/registry/credentials.js';
import { appConfigOf, botLogin } from '@platform/integrations/github/app.js';
import { ownCodeConnection, stopUsingIssues, useGithubIssues, useJiraIssues, useLinearIssues } from '@domains/workspaces/connections.js';
import { loadIdentities } from '@platform/integrations/registry/identities.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { notifyChange } from '@platform/events/changes.js';
import { linearView, removeLinear, setLinearKey, setLinearTeam } from './linear.js';
import { jiraView, removeJira, setJiraCredential, setJiraProject } from './jira.js';
import { checkGithub, checkIntegrations, lastGithubCheck, type CheckedIntegration } from './integration-checks.js';
import { setJiraTeam } from './jira-team.js';
import { jiraTypes, setJiraType } from './jira-settings.js';
import { rereadTrackerStates, setTrackerStates, trackerStates, type Tracker } from './tracker-states.js';
import { setTrackerType, trackerTypes, type TypedTracker } from './tracker-types.js';
import { record, SettingsError } from './settings.js';
import { install, isOwner } from '@platform/config/reach.js';
import { readTeam } from '../access/team.js';
import type { Db } from '@platform/db/db.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// Ajustes → Workspaces (#501, PR 2 of the plan of 15 Nov), admins only:
// a workspace's integrations by role: `?workspace=<slug>`, the default one
// without it (#501, workspaces). Issues and code, one each, and at
// least one agent, all three required: until they're there ronin takes no
// work (the tick) and the dashboard says what's missing.
//   GET  /api/settings/integrations                 what each role has, and what's missing
//   POST /api/settings/integrations/issues/github   the issues on GitHub Issues, by hand
//   POST /api/settings/integrations/issues/remove   no issues connection: ronin stops
//   GET  /api/settings/integrations/check           ?only=&fresh=: asks them whether they answer, behind the page
//   POST /api/settings/integrations/code/token      { token }: another token for the code connection
// The agents are the Claude accounts (claude-accounts.ts); the notices, the
// mail of .env. Never a credential's value: whether there's one and whether
// it answers.

const WHAT = 'Integraciones';

// tone: keep (repo is the scope's name in GitHub)
const MISSING_SCOPE = 'al token le falta el scope repo: márcalo en tus tokens de GitHub, guarda y vuelve a conectarlo. Sirve el mismo.';

const needDb = (): Querier => getDb();

// ronin's identity on GitHub (#617): its GitHub App, a service account
// (an account of its own, a token of it) or a person's own account. That
// one only with one person: with more, what ronin writes would go as them,
// and they couldn't approve the pull requests ronin opens.
export type Identity = { kind: 'app' | 'service' | 'person'; login: string | null; person?: string };

// The person of the team whose GitHub account `githubLogin` is: their
// dashboard login, or the one who connected it in «Mis cuentas».
export async function personOfGithub(db: Db, githubLogin: string): Promise<string | null> {
  const wanted = githubLogin.toLowerCase();
  const team = await readTeam().catch(() => ({ people: {} as Record<string, unknown> }));
  if (wanted in team.people) return wanted;
  const connected = await db
    .selectFrom('person_accounts')
    .innerJoin('identity_accounts', 'identity_accounts.user_id', 'person_accounts.user_id')
    .select('identity_accounts.external_id')
    .where('person_accounts.integration', '=', 'github')
    .where('identity_accounts.integration', '=', 'github')
    .where((eb) => eb.fn('lower', ['person_accounts.account_login']), '=', wanted)
    .executeTakeFirst();
  return connected?.external_id ?? null;
}

// Whether ronin's GitHub account is a person's own: personal mode, or a
// token of someone on the team set in `.env` (Ajustes refuses one, #617).
// Then what they write themselves comes from the same account, and the page
// doesn't mark it as ronin's.
export async function roninIsPerson(db: Db, login: string): Promise<boolean> {
  if (install().ownAccount) return isOwner(login);
  if (!login || login.endsWith('[bot]')) return false;

  return Boolean(await personOfGithub(db, login).catch(() => null));
}

export async function identityOf(db: Db, app: { slug: string } | null, login: string | null): Promise<Identity> {
  if (app) return { kind: 'app', login: botLogin(app.slug) };
  const person = login ? await personOfGithub(db, login) : null;
  return person || isOwner(login) ? { kind: 'person', login, ...(person ? { person } : {}) } : { kind: 'service', login };
}

// A workspace's integrations as the database has them, with what each one
// last answered (integration-checks.ts): never waits for GitHub, Linear or
// JIRA. One not checked yet is null, and the page takes it as working.
export async function integrationsView(slug?: string | null): Promise<unknown> {
  const db = getDb();
  const key = config.connectionsKey;
  const mail = { user: config.gmailUser, password: Boolean(config.gmailAppPassword) };

  const [workspace, state, all] = await Promise.all([
    workspaceBySlug(db, slug),
    readinessBySlug(db, key, slug),
    db.selectFrom('workspaces').select(['slug', 'name']).orderBy('id').execute(),
  ]);
  if (slug && !workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const [code, issues] = await Promise.all([
    connectionRow(db, workspace?.code_connection_id ?? null),
    connectionRow(db, workspace?.issues_connection_id ?? null),
  ]);
  const repos = workspace
    ? (await db.selectFrom('projects').select('repo').where('workspace_id', '=', workspace.id).where('archived_at', 'is', null).orderBy('repo').execute()).map(
        (p) => p.repo,
      )
    : [];
  const isApp = code?.credential_kind === 'app';
  const app = isApp ? appConfigOf(code.config) : null;
  const pending = code?.config.pendingApp as { slug?: string } | undefined;
  const credential = Boolean(code && (isApp ? code.credential_sealed : openCredential(code.credential_sealed, key)));
  const github = code && credential ? lastGithubCheck(code) : null;
  // Not checked yet since the server started: the account it was connected with.
  const login = github?.login ?? (credential && typeof code?.config.login === 'string' ? code.config.login : null);

  return {
    db: true,
    // Which workspace this is, and the others, to choose from.
    workspace: workspace ? { slug: workspace.slug, name: workspace.name } : null,
    workspaces: all,
    ready: state.ready,
    missing: state.missing,
    // Whether it has had a work: until then, it's being set up (#1438).
    worked: workspace ? await hasWorked(db, workspace.id) : false,
    key: Boolean(key),
    personal: install().ownAccount,
    // Whether GitHub's webhooks reach it: an App made here brings them, or not.
    webhooks: install().webhooks,
    code: code && {
      name: code.name,
      integration: code.integration,
      credential,
      github,
      repos,
      identity: code.integration === 'github' && (app || login) ? await identityOf(db, app, login) : null,
      // With more than one person, ronin's identity can't be a person's own account.
      people: install().people,
      // A GitHub another workspace goes with too (#688): configuring it here gives this one its own.
      shared: Boolean(
        workspace &&
        (await db.selectFrom('workspaces').select('id').where('code_connection_id', '=', code.id).where('id', '<>', workspace.id).executeTakeFirst()),
      ),
      // ronin's GitHub App, when it works as one (#610); one made here and not installed yet.
      app: app ? { slug: app.slug, appId: app.appId, installationId: app.installationId, url: githubWeb(`apps/${app.slug}`) } : null,
      pendingApp: pending?.slug ? { slug: pending.slug, install: githubWeb(`apps/${pending.slug}/installations/new`) } : null,
    },
    // How each type of its trackers is listed (#1615).
    shown: workspace && {
      github: await trackerTypes(db, 'github', workspace),
      linear: await trackerTypes(db, 'linear', workspace),
      jira: await trackerTypes(db, 'jira', workspace, { known: true }),
    },
    issues: issues && { name: issues.name, integration: issues.integration, sameAsCode: issues.id === code?.id, repos },
    // What can be chosen for issues now: GitHub Issues, on the code
    // connection when it's GitHub. Linear and JIRA have their own pages.
    options: { github: Boolean(code && code.integration === 'github' && code.roles.includes('issues')) },
    // Linear (#501): its connections and the workspace's team,
    // and the mapping of ronin's states to its team's (#1022).
    linear: await linearView(db, slug).then(async (linear) => ({
      ...linear,
      states: linear.scope ? await trackerStates(db, 'linear', linear.scope.connectionId, linear.scope.teamId, { known: true }) : null,
    })),
    // JIRA (#501): its connection and the workspace's project, with the
    // project's issue types and the mapping of ronin's states to its statuses (#1022).
    jira: await jiraView(db, slug).then(async (jira) => ({
      ...jira,
      types: jira.scope ? await jiraTypes(db, jira.scope.connectionId, jira.scope.projectKey, { known: true }) : null,
      states: jira.scope ? await trackerStates(db, 'jira', jira.scope.connectionId, jira.scope.projectKey, { known: true }) : null,
    })),
    mail,
  };
}

// The same after a change to one of them, once it has answered.
async function checkedView(only: CheckedIntegration, slug?: string | null): Promise<unknown> {
  await checkIntegrations(slug, { only });

  return integrationsView(slug);
}

// What the Registro says the change was about: the workspace too, when there are more.
const about = async (db: Querier, workspace: { slug: string; name: string } | undefined, what: string) =>
  workspace && (await db.selectFrom('workspaces').select('id').limit(2).execute()).length > 1 ? `${WHAT} · ${workspace.name} · ${what}` : `${WHAT} · ${what}`;

export async function linearKey(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setLinearKey(login, body, slug);
  return checkedView('linear', slug);
}

export async function linearRemove(login: string, slug?: string | null): Promise<unknown> {
  await removeLinear(login, slug);
  await workspacesChanged();
  return checkedView('linear', slug);
}

export async function linearTeam(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setLinearTeam(login, body, slug);
  await workspacesChanged();
  return checkedView('linear', slug);
}

export async function jiraKey(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setJiraCredential(login, body, slug);
  return checkedView('jira', slug);
}

export async function jiraRemove(login: string, slug?: string | null): Promise<unknown> {
  await removeJira(login, slug);
  await workspacesChanged();
  return checkedView('jira', slug);
}

export async function jiraProject(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setJiraProject(login, body, slug);
  await workspacesChanged();
  return checkedView('jira', slug);
}

export async function jiraTeamSave(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setJiraTeam(login, body, slug);
  return integrationsView(slug);
}

export async function jiraType(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setJiraType(login, body, slug);
  return checkedView('jira', slug);
}

export async function trackerStatesSave(login: string, tracker: Tracker, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setTrackerStates(login, tracker, body, slug);
  return checkedView(tracker, slug);
}

export async function trackerTypeSave(login: string, tracker: TypedTracker, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await setTrackerType(login, tracker, body, slug);
  return integrationsView(slug);
}

export async function trackerStatesRead(tracker: Tracker, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  await rereadTrackerStates(tracker, body, slug);
  return checkedView(tracker, slug);
}

// "Usar JIRA" (#501): the workspace's issues on its JIRA project.
export async function chooseJiraIssues(login: string, slug?: string | null): Promise<unknown> {
  const db = needDb();
  const before = await workspaceBySlug(db, slug);
  try {
    await useJiraIssues(db, login, slug);
  } catch (error) {
    throw new SettingsError((error as Error).message, { status: 409 });
  }
  await workspacesChanged();
  await record({ login, what: await about(db, before, 'issues'), from: before?.issues_connection_id ? 'otra' : 'sin elegir', to: 'JIRA' });
  return integrationsView(slug);
}

export async function chooseGithubIssues(login: string, slug?: string | null): Promise<unknown> {
  const db = needDb();
  const before = await workspaceBySlug(db, slug);
  try {
    await useGithubIssues(db, login, slug);
  } catch (error) {
    throw new SettingsError((error as Error).message, { status: 409 });
  }
  await workspacesChanged();
  await record({ login, what: await about(db, before, 'issues'), from: before?.issues_connection_id ? 'otra' : 'sin elegir', to: 'GitHub Issues' });
  return integrationsView(slug);
}

// "Usar Linear" (#501, B6c): the workspace's issues on its Linear team.
export async function chooseLinearIssues(login: string, slug?: string | null): Promise<unknown> {
  const db = needDb();
  const before = await workspaceBySlug(db, slug);
  try {
    await useLinearIssues(db, login, slug);
  } catch (error) {
    throw new SettingsError((error as Error).message, { status: 409 });
  }
  await workspacesChanged();
  await record({ login, what: await about(db, before, 'issues'), from: before?.issues_connection_id ? 'otra' : 'sin elegir', to: 'Linear' });
  return integrationsView(slug);
}

export async function removeIssues(login: string, slug?: string | null): Promise<unknown> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  const issues = await connectionRow(db, workspace?.issues_connection_id ?? null);
  if (issues) {
    await stopUsingIssues(db, login, slug);
    await workspacesChanged();
    await record({
      login,
      what: await about(db, workspace, 'issues'),
      from: issues.integration === 'github' ? 'GitHub Issues' : issues.name,
      to: 'sin elegir',
    });
  }
  return integrationsView(slug);
}

// Another token for the code connection: it has to answer GitHub before it's
// kept, and from then it's the one this process and the next jobs use.
// The workspace's own connection (#688): one it shared is split off first.
async function ownConnection(db: Querier, by: string, slug?: string | null): Promise<string> {
  try {
    return await ownCodeConnection(db, by, slug);
  } catch (error) {
    throw new SettingsError((error as Error).message, { status: 409 });
  }
}

// The installation's default connection: its token and login are config's.
const isDefaultConnection = async (db: Querier, id: string) => (await githubConnection(db))?.id === id;

// POST /api/settings/integrations/code/remove (#610): the code connection
// without its App or its token, to choose again. ronin doesn't work on
// GitHub until it has one; with one person, their `gh` token comes back at
// the next start (scripts/local.sh).
export async function removeCodeCredential(login: string, slug?: string | null): Promise<unknown> {
  const db = needDb();
  const workspace = await workspaceBySlug(db, slug);
  const own = workspace ? await ownConnection(db, login, slug) : null;
  // It shared the default's (#688): now it has its own, empty, to choose; the default's stays.
  if (own && own !== workspace?.code_connection_id) {
    await loadIdentities(db, config.connectionsKey);
    notifyChange({ type: 'workspaces' });
    await record({ login, what: `${WHAT} · código`, from: 'el GitHub del workspace principal', to: 'el suyo, sin credencial' });
    return checkedView('github', slug);
  }
  const code = await connectionRow(db, own);
  if (!code || code.integration !== 'github') throw new SettingsError('el workspace no tiene su conexión de GitHub', { status: 409 });
  if (!code.credential_sealed && !code.config.pendingApp) throw new SettingsError('la conexión de GitHub ya no tiene ni App ni token', { status: 409 });
  const was = code.credential_kind === 'app' ? `la GitHub App ${appConfigOf(code.config)?.slug ?? ''}`.trim() : 'un token';
  await clearGithubCredential(db, code.id, login);
  connectionRegistry().forget(code.id);
  if (await isDefaultConnection(db, code.id)) forgetGithubCredential();
  await loadIdentities(db, config.connectionsKey);
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · código`, from: was, to: 'sin credencial' });
  return checkedView('github', slug);
}

export async function setCodeToken(login: string, body: Record<string, unknown>, slug?: string | null): Promise<unknown> {
  const db = needDb();
  if (!config.connectionsKey) throw new SettingsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!token || token.length > 512 || /\s/.test(token)) throw new SettingsError('pega el token, sin espacios');

  const check = await checkGithub(token);
  if (!check.ok) throw new SettingsError(check.error ?? 'GitHub no responde con ese token', { status: 422 });
  if (check.missingScope) throw new SettingsError(MISSING_SCOPE, { status: 422 });
  const person = install().people === 'many' && check.login ? await personOfGithub(db, check.login) : null;
  if (person)
    throw new SettingsError(
      `ese token es de ${check.login}, la cuenta de una persona del equipo (${person}): lo que ronin escribiera saldría a su nombre, y no podría aprobar los pull requests que abre ronin. Usa una GitHub App o el token de una cuenta propia de ronin.`,
      { status: 409 },
    );

  const workspace = await workspaceBySlug(db, slug);
  const code = await connectionRow(db, workspace ? await ownConnection(db, login, slug) : null);
  if (!code || code.integration !== 'github') throw new SettingsError('el workspace todavía no tiene su conexión de GitHub', { status: 409 });
  const before = openCredential(code.credential_sealed, config.connectionsKey);
  const profile = check.login && isOwner(check.login) ? 'personal' : 'service_account';
  await setGithubToken(db, code.id, token, config.connectionsKey, login, check.login, profile);
  // Its adapter keeps the token it was built with: the next read goes with this one.
  connectionRegistry().forget(code.id);
  if (await isDefaultConnection(db, code.id)) {
    if (code.credential_kind === 'app' && check.login) forgetGithubApp(check.login);
    if (check.login) useTokenLogin(check.login);
    applyGithubToken(token);
  }
  await loadIdentities(db, config.connectionsKey);
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · código · token`, from: before ? 'guardado' : 'sin token', to: `otro, de ${check.login ?? 'GitHub'}` });
  return checkedView('github', slug);
}
