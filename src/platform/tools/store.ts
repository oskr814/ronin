import { getDb, type Db } from '../db/db.js';
import { config } from '../config/config.js';
import { unseal } from '../crypto/sealed.js';
import { workspaceToolPurpose } from '../integrations/registry/purpose.js';
import type { ToolAccess, ToolAuth, ToolKindId } from './kind.js';

// The tools of a repository, as the database has them (#1670): those its whole
// workspace uses, and those someone gave it; each with its resource there, if it has one.

export interface RepoTool {
  id: string;
  kind: ToolKindId;
  slug: string;
  name: string;
  baseUrl: string;
  auth: ToolAuth;
  sealed: string;
  purpose: string | null;
  paths: string[];
  access: ToolAccess;
  repo: string;
  resource: string;
  paused: boolean;
}

export async function toolsOf(repos: readonly string[], db: Db = getDb()): Promise<RepoTool[]> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('workspace_tools')
    // Of the workspace each repository is in now: it can move to another.
    .innerJoin('projects', 'projects.workspace_id', 'workspace_tools.workspace_id')
    .leftJoin('workspace_tool_repos', (join) =>
      join.onRef('workspace_tool_repos.tool_id', '=', 'workspace_tools.id').onRef('workspace_tool_repos.repo', '=', 'projects.repo'),
    )
    .selectAll('workspace_tools')
    .select(['projects.repo', 'workspace_tool_repos.resource'])
    .where('projects.archived_at', 'is', null)
    .where('projects.repo', 'in', [...repos])
    .where((eb) => eb.or([eb('workspace_tools.access', '=', 'workspace'), eb('workspace_tool_repos.repo', 'is not', null)]))
    .orderBy('workspace_tools.slug')
    .orderBy('projects.repo')
    .execute();

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as ToolKindId,
    slug: row.slug,
    name: row.name,
    baseUrl: row.base_url,
    auth: row.auth as ToolAuth,
    sealed: row.credential_sealed,
    purpose: row.purpose,
    paths: row.paths,
    access: row.access as ToolAccess,
    repo: row.repo,
    resource: row.resource ?? '',
    paused: row.paused_at !== null,
  }));
}

export const openTool = (id: string, sealed: string): string | null =>
  config.connectionsKey ? unseal(sealed, config.connectionsKey, workspaceToolPurpose(id)) : null;

// Whether it turns the credential down: its page says so, until it answers again.
export async function noteAnswer(id: string, refused: boolean, db: Db = getDb()): Promise<void> {
  await db
    .updateTable('workspace_tools')
    .set({ refused_at: refused ? new Date().toISOString() : null })
    .where('id', '=', id)
    .where('refused_at', refused ? 'is' : 'is not', null)
    .execute();
}

const KEPT_MS = 90 * 24 * 60 * 60_000;

export interface ToolUse {
  toolId: string;
  repo: string;
  login: string | null;
  item: string | null;
  path: string;
  error: string | null;
}

// What was asked, never what it answered; for three months.
export async function noteUse(use: ToolUse, db: Db = getDb()): Promise<void> {
  await db
    .insertInto('workspace_tool_uses')
    .values({ tool_id: use.toolId, repo: use.repo, login: use.login, item: use.item, path: use.path.slice(0, 500), error: use.error?.slice(0, 500) ?? null })
    .execute();
  await db
    .deleteFrom('workspace_tool_uses')
    .where('tool_id', '=', use.toolId)
    .where('at', '<', new Date(Date.now() - KEPT_MS))
    .execute();
}
