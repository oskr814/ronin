import { sql } from 'kysely';
import { Hono } from 'hono';
import type { DashboardEnv } from '@domains/access/types.js';
import { BLOCK_QUOTA } from '@domains/model/keys.js';
import { placeOf, programKinds } from '@platform/agents/program/pins.js';
import { cancelInstall, missingProgram, programsStatus, removableBytes, startInstall } from '@platform/agents/program/programs.js';
import type { ProgramStatus } from '@platform/agents/program/state.js';
import { isRemovable, uninstall } from '@platform/agents/program/uninstall.js';
import { getDb, type Db } from '@platform/db/db.js';
import { notifyChange } from '@platform/events/changes.js';
import { adminsOnly, onError, onlyJson } from '@platform/http/middleware.js';
import { record, SettingsError } from './settings.js';

// The agents' programs, for the dashboard (#1381). Under /api/programs:
//   GET  /                  how each one is, for everybody: the notice above every page
//   POST /<agent>/install   admins only; it goes on by itself
//   POST /<agent>/cancel    admins only
//   POST /<agent>/uninstall admins only (#1488); not while a workspace has it connected, or it runs

export interface ProgramView extends ProgramStatus {
  // An account is connected: ronin installs it on its own.
  used: boolean;
  // The works that wait for it.
  waiting: number;
  // Where it's connected; empty for who isn't an admin.
  workspaces: string[];
  // What uninstalling it frees; null when it can't be uninstalled.
  frees: number | null;
}

const LIST = new Intl.ListFormat('es');

// The workspaces where each agent is connected, by name: with a credential,
// or for Codex, whose login is a folder and not a credential here, with its
// account. A credential left in no workspace runs nothing, so it doesn't count.
async function workspacesUsing(db: Db): Promise<Map<string, string[]>> {
  const rows = await db
    .selectFrom('connections')
    .innerJoin('workspace_agents', 'workspace_agents.connection_id', 'connections.id')
    .innerJoin('workspaces', 'workspaces.id', 'workspace_agents.workspace_id')
    .select(['connections.integration', 'workspaces.name'])
    .distinct()
    .where('connections.integration', 'in', programKinds())
    .where('connections.disabled_at', 'is', null)
    .where((eb) => eb.or([eb('connections.credential_sealed', 'is not', null), eb('connections.integration', '=', 'codex')]))
    .orderBy('workspaces.name')
    .execute();

  const using = new Map<string, string[]>();
  for (const { integration, name } of rows) using.set(integration, [...(using.get(integration) ?? []), name]);

  return using;
}

// The agents that ronin keeps installed.
export const agentsInUse = async (db: Db): Promise<string[]> => [...(await workspacesUsing(db)).keys()];

async function waitingFor(db: Db, kind: string): Promise<number> {
  const row = await db
    .selectFrom('blocks')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('reason', '=', BLOCK_QUOTA)
    .where('resolved_at', 'is', null)
    .where(sql<string>`unblock->>'resource'`, 'like', `${kind}:%`)
    .executeTakeFirst();

  return Number(row?.n ?? 0);
}

// `admin`: only they see the names of the workspaces, which may not be the reader's.
export async function programsView(db: Db, admin = false): Promise<{ programs: ProgramView[] }> {
  const [all, using] = await Promise.all([programsStatus(), workspacesUsing(db)]);

  const programs = all.map(async (p) => {
    const workspaces = using.get(p.kind) ?? [];
    const used = workspaces.length > 0;
    const waiting = used && p.step !== 'installed' ? await waitingFor(db, p.kind) : 0;
    const frees = admin && !used ? await removableBytes(p.kind) : null;

    return { ...p, used, waiting, frees, workspaces: admin ? workspaces : [] };
  });

  return { programs: await Promise.all(programs) };
}

const REFUSED = {
  busy: (name: string) => `${name} se está instalando. Se puede desinstalar al terminar.`,
  running: (name: string) => `${name} está en uso: hay una corrida, un chat o un inicio de sesión en curso. Se puede desinstalar al terminar.`,
};

async function removeProgram(db: Db, kind: string, login: string): Promise<void> {
  const place = placeOf(kind);
  if (!place || !isRemovable(place)) throw new SettingsError('Ese agente no está instalado, o viene con la imagen.', { status: 409 });
  const { name, version } = place.pin;
  const workspaces = (await workspacesUsing(db)).get(kind);
  // Connected, it would be installed again on its own.
  if (workspaces) throw new SettingsError(`${name} está conectado en ${LIST.format(workspaces)}: primero se quita esa conexión.`, { status: 409 });

  const end = await uninstall(place);
  if (end !== 'uninstalled') throw new SettingsError(REFUSED[end](name), { status: 409 });

  notifyChange({ type: 'workspaces' });
  await record({ login, what: `Agentes · ${name}`, from: version, to: 'desinstalado' });
}

// Before an account is connected: its page asks for it first.
export function requireProgram(kind: string): void {
  const name = missingProgram(kind);
  if (name) throw new SettingsError(`Falta instalar ${name}: se instala en esta misma página.`, { status: 409 });
}

export function programsRoutes(deps: { installed: (kind: string) => Promise<void> }) {
  const admins = adminsOnly('solo los administradores instalan y desinstalan los agentes');
  const known = (kind: string) => {
    if (!programKinds().includes(kind)) throw new SettingsError('Ese agente no se instala desde ronin.', { status: 404 });
    return kind;
  };

  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => c.json(await programsView(getDb(), Boolean(c.env.access?.admin)), 200))
    .post('/:kind/install', admins, onlyJson, async (c) => {
      const kind = known(c.req.param('kind'));
      const name = missingProgram(kind);
      if (name) {
        await startInstall(kind, {
          auto: (await agentsInUse(getDb())).includes(kind),
          onEnd: (end) => (end === 'installed' ? deps.installed(kind) : undefined),
        });
        await record({ login: c.env.session.login, what: `Agentes · ${name}`, from: 'sin instalar', to: 'se pidió instalar' });
      }

      return c.json(await programsView(getDb(), true), 200);
    })
    .post('/:kind/cancel', admins, onlyJson, async (c) => {
      cancelInstall(known(c.req.param('kind')));

      return c.json(await programsView(getDb(), true), 200);
    })
    .post('/:kind/uninstall', admins, onlyJson, async (c) => {
      await removeProgram(getDb(), known(c.req.param('kind')), c.env.session.login);

      return c.json(await programsView(getDb(), true), 200);
    });
}
