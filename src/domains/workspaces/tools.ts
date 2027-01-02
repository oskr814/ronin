import { randomUUID } from 'node:crypto';
import { config } from '@platform/config/config.js';
import { seal } from '@platform/crypto/sealed.js';
import { getDb } from '@platform/db/db.js';
import { notifyChange } from '@platform/events/changes.js';
import { workspaceToolPurpose } from '@platform/integrations/registry/purpose.js';
import { toolGet, type ToolGet } from '@platform/tools/request.js';
import { KINDS, type ToolSite } from '@platform/tools/site.js';
import { noteAnswer, openTool } from '@platform/tools/store.js';
import type { ToolAccess, ToolAuth, ToolKindId } from '@platform/tools/kind.js';
import { workspaceOf } from './gateways.js';
import { record, SettingsError } from './settings.js';
import { probeTool } from './tool-probe.js';
import { authOf, credentialOf, fieldsOf, NAMES, slugFor } from './tool-fields.js';

// The optional tools of a workspace (#1670), as an admin leaves them in its
// page: each one answers before it's kept, and its credential never comes
// back. What the agents do with them is in platform/tools/.

const WHAT = 'Workspaces';
const LAST_USES = 20;

export interface ToolView {
  id: string;
  kind: ToolKindId;
  slug: string;
  name: string;
  url: string;
  auth: ToolAuth;
  purpose: string | null;
  paths: string[];
  access: ToolAccess;
  // 'refused': it turned the credential down. 'locked': the credential doesn't open with this installation's key.
  state: 'ok' | 'paused' | 'refused' | 'locked';
  since: string | null;
  by: string;
  repos: Array<{ repo: string; resource: string }>;
  uses: Array<{ at: string; repo: string; login: string | null; item: string | null; path: string; error: string | null }>;
}

async function rowOf(slug: string, id: string) {
  const db = getDb();
  await workspaceOf(db, slug);
  const row = /^[0-9a-f-]{36}$/.test(id)
    ? await db
        .selectFrom('workspace_tools')
        .innerJoin('workspaces', 'workspaces.id', 'workspace_tools.workspace_id')
        .selectAll('workspace_tools')
        .where('workspace_tools.id', '=', id)
        .where('workspaces.slug', '=', slug)
        .executeTakeFirst()
    : undefined;
  if (!row) throw new SettingsError('Esa herramienta ya no está en el workspace.', { status: 404 });

  return row;
}

type Row = Awaited<ReturnType<typeof rowOf>>;

const siteOf = (row: Row): ToolSite | null => {
  const credential = openTool(row.id, row.credential_sealed);

  return credential === null ? null : { baseUrl: row.base_url, auth: row.auth as ToolAuth, credential };
};

function stateOf(row: Row): Pick<ToolView, 'state' | 'since'> {
  if (row.paused_at) return { state: 'paused', since: row.paused_at.toISOString() };
  if (!siteOf(row)) return { state: 'locked', since: null };
  if (row.refused_at) return { state: 'refused', since: row.refused_at.toISOString() };

  return { state: 'ok', since: null };
}

export async function toolsView(slug: string): Promise<{ repos: string[]; tools: ToolView[] }> {
  const db = getDb();
  const { repos } = await workspaceOf(db, slug);
  const rows = await db
    .selectFrom('workspace_tools')
    .innerJoin('workspaces', 'workspaces.id', 'workspace_tools.workspace_id')
    .selectAll('workspace_tools')
    .where('workspaces.slug', '=', slug)
    .orderBy('workspace_tools.name')
    .execute();
  const tools = await Promise.all(
    rows.map(async (row): Promise<ToolView> => {
      const [chosen, uses] = await Promise.all([
        db.selectFrom('workspace_tool_repos').select(['repo', 'resource']).where('tool_id', '=', row.id).orderBy('repo').execute(),
        db.selectFrom('workspace_tool_uses').selectAll().where('tool_id', '=', row.id).orderBy('at', 'desc').limit(LAST_USES).execute(),
      ]);

      return {
        id: row.id,
        kind: row.kind as ToolKindId,
        slug: row.slug,
        name: row.name,
        url: row.base_url,
        auth: row.auth as ToolAuth,
        purpose: row.purpose,
        paths: row.paths,
        access: row.access as ToolAccess,
        ...stateOf(row),
        by: row.created_by,
        repos: chosen.filter((c) => repos.includes(c.repo)),
        uses: uses.map(({ at, repo, login, item, path, error }) => ({ at: at.toISOString(), repo, login, item, path, error })),
      };
    }),
  );

  return { repos, tools };
}

const logged = (login: string, slug: string, from: string, to: string) => record({ login, what: `${WHAT} · ${slug} · Herramientas`, from, to });

// Asked first, then kept with its credential sealed. `options`: what there is for each repository to choose.
export async function connectTool(
  login: string,
  slug: string,
  body: Record<string, unknown>,
  get: ToolGet = toolGet,
): Promise<{ id: string; slug: string; options: string[] }> {
  const db = getDb();
  await workspaceOf(db, slug);
  const fields = fieldsOf(body);
  const site = { baseUrl: fields.baseUrl, auth: authOf(fields.kind, body), credential: credentialOf(body) };
  if (!config.connectionsKey) throw new SettingsError('Falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar la credencial.', { status: 409 });

  const options = await probeTool(fields, site, get);
  const id = randomUUID();
  const { id: workspace } = await db.selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirstOrThrow();
  const taken = await db.selectFrom('workspace_tools').select('slug').where('workspace_id', '=', workspace).execute();
  const named = slugFor(
    fields.kind,
    fields.kind === 'api' ? fields.name : fields.kind,
    taken.map((t) => t.slug),
  );
  await db
    .insertInto('workspace_tools')
    .values({
      id,
      workspace_id: workspace,
      kind: fields.kind,
      slug: named,
      name: fields.name,
      base_url: fields.baseUrl,
      auth: JSON.stringify(site.auth),
      credential_sealed: seal(site.credential, config.connectionsKey, workspaceToolPurpose(id)),
      purpose: fields.purpose,
      paths: JSON.stringify(fields.paths),
      created_by: login,
    })
    .execute();
  await changed(login, slug, '—', `${fields.name} (${fields.baseUrl}), conectada`);

  return { id, slug: named, options };
}

async function changed(login: string, slug: string, from: string, to: string): Promise<void> {
  notifyChange({ type: 'workspaces' });
  await logged(login, slug, from, to);
}

// Whatever comes changes, asked again before it's kept. Another server needs
// the credential again: the one there is isn't sent to an address nobody gave it for.
export async function editTool(login: string, slug: string, id: string, body: Record<string, unknown>, get: ToolGet = toolGet): Promise<{ options: string[] }> {
  const row = await rowOf(slug, id);
  const auth = row.auth as ToolAuth;
  const given = {
    name: row.name,
    url: row.base_url,
    purpose: row.purpose ?? '',
    paths: row.paths,
    auth: auth.type,
    ...(auth.type === 'basic' ? { user: auth.user } : {}),
    ...(auth.type === 'header' ? { header: auth.header } : {}),
    ...body,
    kind: row.kind,
  };
  const fields = fieldsOf(given);
  const typed = typeof body.credential === 'string' && body.credential.trim() !== '';
  if (!typed && new URL(fields.baseUrl).origin !== new URL(row.base_url).origin)
    throw new SettingsError('La URL es de otro servidor: hace falta escribir la credencial otra vez.');

  const credential = typed ? credentialOf(body) : openTool(row.id, row.credential_sealed);
  if (credential === null) throw new SettingsError('La credencial guardada no se puede abrir: hace falta escribirla otra vez.');
  if (!config.connectionsKey) throw new SettingsError('Falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar la credencial.', { status: 409 });

  const site = { baseUrl: fields.baseUrl, auth: authOf(fields.kind, given), credential };
  const options = await probeTool(fields, site, get);
  await getDb()
    .updateTable('workspace_tools')
    .set({
      name: fields.name,
      base_url: fields.baseUrl,
      auth: JSON.stringify(site.auth),
      credential_sealed: seal(credential, config.connectionsKey, workspaceToolPurpose(row.id)),
      purpose: fields.purpose,
      paths: JSON.stringify(fields.paths),
      refused_at: null,
    })
    .where('id', '=', row.id)
    .execute();
  await changed(login, slug, `${row.name} (${row.base_url})`, `${fields.name} (${fields.baseUrl})${typed ? ', con otra credencial' : ''}`);

  return { options };
}

// Asked again with what's kept: whether it answers, and what there is to choose.
export async function checkTool(slug: string, id: string, get: ToolGet = toolGet): Promise<{ options: string[] }> {
  const row = await rowOf(slug, id);
  const site = siteOf(row);
  if (!site) throw new SettingsError('La credencial guardada no se puede abrir: hace falta escribirla otra vez.', { status: 409 });

  const fields = { kind: row.kind as ToolKindId, paths: row.paths };
  try {
    const options = await probeTool(fields, site, get);
    await noteAnswer(row.id, false);

    return { options };
  } catch (error) {
    if (error instanceof SettingsError && error.details.refused) await noteAnswer(row.id, true);
    throw error;
  }
}

// What each repository has of it, the whole list each time: where its agents
// look first, and with `access: 'repos'` the only thing that may be asked.
export async function setToolRepos(login: string, slug: string, id: string, body: Record<string, unknown>): Promise<{ repos: number }> {
  const row = await rowOf(slug, id);
  const { repos } = await workspaceOf(getDb(), slug);
  if (!Array.isArray(body.repos)) throw new SettingsError('Los repositorios de una herramienta son una lista.');

  const resource = KINDS[row.kind as ToolKindId]?.resource ?? null;
  const chosen = new Map<string, string>();
  for (const one of body.repos as Array<Record<string, unknown> | null>) {
    const repo = typeof one?.repo === 'string' ? one.repo : '';
    const given = typeof one?.resource === 'string' ? one.resource.trim().replace(/^\/+|\/+$/g, '') : '';
    if (!repos.includes(repo)) throw new SettingsError('Ese repositorio no es de este workspace.');
    if (resource && !resource.valid(given)) throw new SettingsError(`Falta decir qué le toca a ${repo} en ${NAMES[row.kind as ToolKindId] ?? row.name}.`);
    chosen.set(repo, resource ? given : '');
  }

  const before = await getDb().selectFrom('workspace_tool_repos').select(['repo', 'resource']).where('tool_id', '=', row.id).orderBy('repo').execute();
  await getDb()
    .transaction()
    .execute(async (trx) => {
      await trx.deleteFrom('workspace_tool_repos').where('tool_id', '=', row.id).execute();
      if (chosen.size)
        await trx
          .insertInto('workspace_tool_repos')
          .values([...chosen].map(([repo, at]) => ({ tool_id: row.id, repo, resource: at })))
          .execute();
    });
  const said = (list: Array<{ repo: string; resource: string }>) =>
    list.map((c) => (c.resource ? `${c.repo} (${c.resource})` : c.repo)).join(', ') || 'ninguno';
  await changed(login, slug, `${row.name}: ${said(before)}`, `${row.name}: ${said([...chosen].map(([repo, at]) => ({ repo, resource: at })))}`);

  return { repos: chosen.size };
}

const ACCESS: Record<ToolAccess, string> = { workspace: 'la consulta todo el workspace', repos: 'se consulta según los repositorios' };

export async function setToolAccess(login: string, slug: string, id: string, body: Record<string, unknown>): Promise<{ access: ToolAccess }> {
  const row = await rowOf(slug, id);
  const access = body.access as ToolAccess;
  if (access !== 'workspace' && access !== 'repos') throw new SettingsError('La consulta todo el workspace, o cada quien según sus repositorios.');

  await getDb().updateTable('workspace_tools').set({ access }).where('id', '=', row.id).execute();
  await changed(login, slug, `${row.name}: ${ACCESS[row.access as ToolAccess]}`, `${row.name}: ${ACCESS[access]}`);

  return { access };
}

export async function pauseTool(login: string, slug: string, id: string, body: Record<string, unknown>): Promise<{ paused: boolean }> {
  const row = await rowOf(slug, id);
  const paused = body.paused === true;
  await getDb()
    .updateTable('workspace_tools')
    .set({ paused_at: paused ? new Date().toISOString() : null })
    .where('id', '=', row.id)
    .execute();
  const label = (on: boolean) => `${row.name}, ${on ? 'en pausa' : 'activa'}`;
  await changed(login, slug, label(row.paused_at !== null), label(paused));

  return { paused };
}

// Out, with its credential and its uses.
export async function removeTool(login: string, slug: string, id: string): Promise<{ removed: true }> {
  const row = await rowOf(slug, id);
  await getDb().deleteFrom('workspace_tools').where('id', '=', row.id).execute();
  await changed(login, slug, row.name, 'quitada');

  return { removed: true };
}
