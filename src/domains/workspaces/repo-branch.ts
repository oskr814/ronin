import { Remembered } from '@platform/cache/remembered.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import { connectionRow, githubConnection, missingWorkspace, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { SettingsError } from './settings.js';

// The branch each repo of a workspace works from (#1437): the main one its
// code integration says when it's added, unless another is chosen. A repo
// already in ronin keeps its own: its workspace's page only says how it
// compares with what the integration has now.

// As many as the integration reads: `query` finds by part of the name.
const MAX_BRANCHES = 1000;

export interface NewRepoBranch {
  // The one it works from; null when none was chosen and the main one couldn't be read.
  branch: string | null;
  // The repository's main one; null when it couldn't be read.
  main: string | null;
  // Whether `branch` was asked for: also a repo that comes back takes it.
  chosen: boolean;
}

export interface RepoBranch {
  branch: string;
  main: string | null;
  // Whether the repository has `branch`; null when it couldn't be read.
  found: boolean | null;
}

export const withoutRemote = (ref: string): string => ref.replace(/^origin\//, '');

// The branch written in Ajustes, with or without `origin/`; null if empty.
function chosenBranch(given: unknown): string | null {
  const branch = typeof given === 'string' ? withoutRemote(given.trim()) : '';
  if (!branch) return null;
  if (!/^[\w./-]+$/.test(branch)) throw new SettingsError('La rama base es un nombre de rama, p. ej. develop.');

  return branch;
}

// By the workspace and not by the repo (codeOf): a repo being added isn't in it yet.
async function codeConnectionOf(db: Querier, slug: string): Promise<string | null> {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(missingWorkspace(slug), { status: 404 });

  return workspace.code_connection_id ?? (await githubConnection(db))?.id ?? null;
}

async function codeOfWorkspace(db: Querier, slug: string): Promise<CodeIntegration | null> {
  const connection = await codeConnectionOf(db, slug);

  return connection ? resolveIntegration(connection, 'code') : null;
}

async function hasBranch(code: CodeIntegration, repo: string, branch: string): Promise<boolean | null> {
  if (!code.listBranches) return null;
  const listed = await code.listBranches({ repo }, { query: branch, first: MAX_BRANCHES });

  return listed.some((b) => b.name === branch);
}

// How `branch` (or, without one, the main) is in the repository. What the
// integration doesn't answer, or has no credential for yet, is null.
async function readBranch(code: () => Promise<CodeIntegration | null>, repo: string, branch: string | null): Promise<Omit<RepoBranch, 'branch'>> {
  try {
    const integration = await code();
    const main = (await integration?.defaultBranch?.({ repo })) ?? null;
    if (!integration || !branch) return { main, found: null };

    return { main, found: branch === main || (await hasBranch(integration, repo, branch)) };
  } catch (error) {
    log.error(`repositorios: no se pudieron leer las ramas de ${repo}`, error);

    return { main: null, found: null };
  }
}

export async function branchForNewRepo(slug: string, repo: string, given: unknown): Promise<NewRepoBranch> {
  const chosen = chosenBranch(given);
  const { main, found } = await readBranch(() => codeOfWorkspace(getDb(), slug), repo, chosen);
  if (found === false) throw new SettingsError(`No hay ninguna rama ${chosen} en ${repo}.`);

  return { branch: chosen ?? main, main, chosen: chosen !== null };
}

// The repositories the workspace's credential reaches (#1438) that aren't in
// ronin yet, each with its main branch, to choose the new one from. Null
// when they can't be read: the name is written by hand then.
// Kept a few minutes: GitHub gives them page by page.
const REACHED_TTL_MS = 5 * 60_000;
const reached = new Remembered<Awaited<ReturnType<NonNullable<CodeIntegration['listProjects']>>>>(REACHED_TTL_MS);

export async function reachableRepos(slug: string): Promise<{ repos: Array<{ repo: string; main: string }> | null }> {
  const db = getDb();
  const connection = await connectionRow(db, await codeConnectionOf(db, slug).catch(() => null));
  const code = connection ? await resolveIntegration(connection.id, 'code').catch(() => null) : null;
  if (!connection || !code?.listProjects) return { repos: null };

  try {
    const [found, projects] = await Promise.all([
      reached.get(connection.id, () => code.listProjects!(), { of: connection.credential_sealed ?? '' }),
      db.selectFrom('projects').select('repo').where('archived_at', 'is', null).execute(),
    ]);
    const taken = new Set(projects.map((p) => p.repo.toLowerCase()));

    return { repos: found.filter((p) => !taken.has(p.repo.toLowerCase())).map((p) => ({ repo: p.repo, main: p.defaultBranch })) };
  } catch (error) {
    log.error(`repositorios: no se pudo leer la lista del workspace ${slug}`, error);

    return { repos: null };
  }
}

export async function repoBranchesView(slug: string): Promise<{ branches: Record<string, RepoBranch> }> {
  const db = getDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(missingWorkspace(slug), { status: 404 });

  const projects = await db
    .selectFrom('projects')
    .select(['repo', 'config'])
    .where('workspace_id', '=', workspace.id)
    .where('archived_at', 'is', null)
    .orderBy('repo')
    .execute();

  const read = await Promise.all(
    projects.map(async ({ repo, config: entry }) => {
      const branch = withoutRemote(typeof entry.worktreeBaseRef === 'string' ? entry.worktreeBaseRef : config.worktreeBaseRef);

      return [repo, { branch, ...(await readBranch(() => codeOfWorkspace(db, slug), repo, branch)) }] as const;
    }),
  );

  return { branches: Object.fromEntries(read) };
}
