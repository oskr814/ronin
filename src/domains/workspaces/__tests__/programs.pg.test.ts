import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { DashboardEnv } from '@domains/access/types.js';

// The agents' programs for the dashboard (#1381). The installs themselves
// are program/install.test.ts's.

useTestDb(['quotas', 'blocks', 'workspace_agents', 'workspaces', 'connections']);

const { getDb } = await import('@platform/db/db.js');
const { missingProgram } = await import('@platform/agents/program/programs.js');
const { noteUse } = await import('@platform/agents/program/uninstall.js');
const { placeOf } = await import('@platform/agents/program/pins.js');
const { answersWhen, waitNotice, canLaunch, quotaWaitText, quotaWait } = await import('@platform/quotas/gate.js');
const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { agentsInUse, programsRoutes, programsView, requireProgram } = await import('../programs.js');

const NOW = new Date('2026-12-24T12:03:00Z');

const connect = async (credential: string | null, workspace: string | null = 'Northwind') => {
  const { id } = await getDb()
    .insertInto('connections')
    .values({
      integration: 'claude',
      name: 'Claude · acme',
      roles: ['agent'],
      actor_profile: 'service_account',
      credential_kind: 'subscription',
      credential_sealed: credential,
      config: '{}',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (!workspace) return;

  const { id: workspaceId } = await getDb()
    .insertInto('workspaces')
    .values({ slug: workspace.toLowerCase(), name: workspace, issues_scope: '{}' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await getDb().insertInto('workspace_agents').values({ workspace_id: workspaceId, connection_id: id }).execute();
};

const block = (id: string, resource: string) =>
  getDb()
    .insertInto('blocks')
    .values({ entity_type: 'work', entity_id: id, reason: 'quota_exhausted', detail: 'x', unblock: JSON.stringify({ resource }) } as never)
    .execute();

const put = () => {
  const { dir, pin } = placeOf('claude')!;
  const bin = join(dir, pin.version, pin.build.bin);
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, '');
};

beforeEach(() => {
  vi.stubEnv('RONIN_AGENTS_DIR', mkdtempSync(join(tmpdir(), 'ronin-programs-')));
  vi.stubEnv('CLAUDE_COMMAND', 'claude');
  vi.stubEnv('CODEX_COMMAND', 'codex');
});
afterEach(() => vi.unstubAllEnvs());

describe('the programs, for the dashboard', () => {
  it('says an account waits for it, and how many works', async () => {
    await connect('sellado');
    await block('1', 'claude:acme');
    await block('2', 'claude:acme');
    await block('3', 'codex:equipo');

    const { programs } = await programsView(getDb());

    expect(programs).toMatchObject([
      { kind: 'claude', name: 'Claude Code', step: 'missing', used: true, waiting: 2 },
      { kind: 'codex', name: 'Codex', step: 'missing', used: false, waiting: 0 },
    ]);
  });

  it('is not in use without a connected account', async () => {
    await connect(null);

    expect((await programsView(getDb())).programs).toMatchObject([
      { used: false, waiting: 0 },
      { used: false, waiting: 0 },
    ]);
  });

  it("uses Codex while its account is a workspace's: its login is a folder, not a credential", async () => {
    const db = getDb();
    const { id } = await db
      .insertInto('connections')
      .values({
        integration: 'codex',
        name: 'Codex · equipo',
        roles: ['agent'],
        actor_profile: 'service_account',
        credential_kind: 'subscription',
        config: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const before = await agentsInUse(db);
    const workspace = await db
      .insertInto('workspaces')
      .values({ slug: 'northwind', name: 'Northwind', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();

    await db.insertInto('workspace_agents').values({ workspace_id: workspace.id, connection_id: id }).execute();

    expect([before, await agentsInUse(db)]).toEqual([[], ['codex']]);
  });

  it('is asked for before connecting', () => {
    expect(() => requireProgram('claude')).toThrow('Falta instalar Claude Code: se instala en esta misma página.');
    put();
    expect(() => requireProgram('claude')).not.toThrow();
  });

  it('is shown to everybody and installed by an admin only', async () => {
    const app = programsRoutes({ installed: async () => {} });
    const env = { access: { admin: false } } as unknown as DashboardEnv['Bindings'];

    const seen = await app.request('/', {}, env);
    const asked = await app.request('/claude/install', { method: 'POST', headers: { 'content-type': 'application/json' } }, env);

    expect([seen.status, asked.status]).toEqual([200, 403]);
  });
});

describe('uninstalling a program (#1488)', () => {
  const app = programsRoutes({ installed: async () => {} });
  const as = (admin: boolean) => ({ access: { admin }, session: { login: 'ana-dev' } }) as unknown as DashboardEnv['Bindings'];
  const ask = (admin = true) => app.request('/claude/uninstall', { method: 'POST', headers: { 'content-type': 'application/json' } }, as(admin));

  it('takes it out, and it does not come back on its own: a credential in no workspace runs nothing', async () => {
    await connect('sellado', null);
    put();

    const answer = await ask();

    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { programs: unknown[] }).programs[0]).toMatchObject({ step: 'missing', used: false, frees: null });
    expect(await agentsInUse(getDb())).toEqual([]);
  });

  it('is refused while a workspace has it connected, and says which', async () => {
    await connect('sellado');
    put();

    const answer = await ask();

    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain('Claude Code está conectado en Northwind: primero se quita esa conexión.');
    expect(missingProgram('claude')).toBeNull();
  });

  it('is refused to who is not an admin, who does not see the names of the workspaces either', async () => {
    await connect('sellado');
    put();

    const seen = async (admin: boolean) => ((await (await app.request('/', {}, as(admin))).json()) as { programs: unknown[] }).programs[0];

    expect((await ask(false)).status).toBe(403);
    expect(await seen(false)).toMatchObject({ used: true, workspaces: [], frees: null });
    expect(await seen(true)).toMatchObject({ used: true, workspaces: ['Northwind'], frees: null });
  });

  it('is refused while it runs, or when it is not there', async () => {
    expect((await ask()).status).toBe(409);
    put();
    const child = new EventEmitter();
    noteUse('claude', child);

    const running = await ask();
    child.emit('close', 0);

    expect([running.status, await running.text()]).toEqual([409, expect.stringContaining('está en uso')]);
    expect((await ask()).status).toBe(200);
  });
});

describe('what runs on an agent without its program', () => {
  it('waits, whatever its quota says, and goes on once it is there', async () => {
    const waits = await canLaunch('claude:acme', NOW);
    put();
    const goes = await canLaunch('claude:acme', NOW);

    expect(waits).toMatchObject({ ok: false, quota: { name: 'acme', reason: 'program', resetAt: '2026-12-24T12:15:00.000Z' } });
    expect(goes.ok).toBe(true);
  });

  it('says what it waits for', async () => {
    const repo = { productRepo: 'acme/tienda', productRepoPath: '/nope', claudeConfigDir: '/x/.claude-acme' };

    const wait = await withActiveRepo(repo, () => quotaWait(NOW));

    expect(wait).toMatchObject({ gated: true, reason: 'program' });
    expect(quotaWaitText(wait!, NOW)).toBe('Espera que termine de instalarse el agente');
    expect(waitNotice(answersWhen(wait!, NOW))).toBe('El agente todavía no está instalado: el mensaje espera y ronin responde al terminar de instalarlo.');
  });
});
