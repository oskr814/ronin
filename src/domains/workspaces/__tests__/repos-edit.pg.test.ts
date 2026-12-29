import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import type { AppEntry } from '@ui/app-file/types.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

const config = vi.hoisted(() => ({ worktreeBaseRef: 'origin/main', agentModel: 'opus', agentEffort: 'high' }));
vi.mock('@platform/config/config.js', () => ({
  config,
  taskEnvModel: () => undefined,
  taskEnvEffort: () => undefined,
  taskDefaultModel: (t: string) => (t === 'write-update' ? 'haiku' : undefined),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const planning = vi.fn(async () => ({ projects: [{ id: 'p1', name: 'Mejoras de backoffice' }], cycles: [], people: [] }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => ({ issues: { planning } }) }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoApps: async () => ['backoffice', 'tienda'],
}));

const { readSettingsLog } = await import('../settings.js');
const { editRepo, reposView } = await import('../repos.js');
const { loadRepos } = await import('@platform/config/repos.js');

const SC = 'northwind/shoppingcart';
let db: Db;
let drop: () => Promise<void>;
// Each repo's entry as the base has it (#662).
const file = async () => (await db.selectFrom('projects').select('config').orderBy('id').execute()).map((r) => r.config as Record<string, any>);
const manifest = (...apps: AppEntry[]) => JSON.stringify({ apps });
const edit = async (body: Record<string, unknown>) => editRepo('jefa', SC, body, await loadRepos());

beforeAll(async () => {
  if (!TEST_DATABASE_URL) return;
  ({ db, drop } = await testDb());
});
afterAll(async () => {
  setDb(null);
  await drop?.();
});

beforeEach(async () => {
  if (!TEST_DATABASE_URL) return;
  setDb(db);
  await db.deleteFrom('projects').execute();
  const workspace =
    (await db.selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirst()) ??
    (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow());
  for (const entry of [
    {
      productRepo: SC,
      productRepoPath: '/sc',
      claudeConfigDir: '/c',
      extra: 'se queda',
      portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' } }, notifyTo: ['ana@x.com', 'luis@x.com'] },
    },
    { productRepo: 'Contoso/contoso', productRepoPath: '/bm' },
  ])
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace.id, repo: entry.productRepo, config: JSON.stringify(entry) })
      .execute();
  process.env.LINEAR_API_KEY_NORTHWIND = 'lin_x';
  process.env.ANTHROPIC_API_KEY_NORTHWIND = 'sk-ant-x';
});

describe.runIf(TEST_DATABASE_URL)('editRepo', () => {
  it("writes the change into the repo's entry, keeps what it doesn't touch, and the Registro", async () => {
    await edit({ baseRef: 'origin/develop' });
    await edit({ portalName: 'Northwind HN' });
    const sc = (await file())[0];
    expect(sc).toMatchObject({ worktreeBaseRef: 'origin/develop', extra: 'se queda', claudeConfigDir: '/c', portal: { name: 'Northwind HN' } });
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual([
      `Repositorios · ${SC} · nombre en el portal: Northwind → Northwind HN`,
      `Repositorios · ${SC} · rama base: la de .env (origin/main) → origin/develop`,
    ]);
  });

  it('puts an app of ronin.app.json in the portal and takes it out, but never the last one', async () => {
    await edit({ app: { id: 'tienda', portal: true } });
    await edit({ app: { id: 'tienda', name: 'Tienda', description: 'La tienda en línea' } });
    expect((await file())[0].portal.apps.tienda).toEqual({ name: 'Tienda', description: 'La tienda en línea' });
    await edit({ app: { id: 'backoffice', portal: false } });
    await expect(edit({ app: { id: 'tienda', portal: false } })).rejects.toThrow(/al menos una/);
    await expect(edit({ app: { id: 'otra', portal: true } })).rejects.toThrow(/ronin.app.json/);
    expect(Object.keys((await file())[0].portal.apps)).toEqual(['tienda']);
  });

  it('turns deploys on and off', async () => {
    await edit({ deploy: { on: true, selective: true } });
    expect((await file())[0]).toMatchObject({
      deploy: { selective: true },
    });
    await edit({ deploy: { on: false } });
    expect((await file())[0].deploy).toBeUndefined();
  });

  it('turns the bitácora off in the portal and on in the previews, app by app (#437)', async () => {
    await edit({ app: { id: 'backoffice', knowledgePortal: false, knowledgePreviews: true } });
    expect((await file())[0].knowledge).toEqual({ portalOff: ['backoffice'], previews: ['backoffice'] });
    await edit({ app: { id: 'backoffice', knowledgePortal: true } });
    expect((await file())[0].knowledge).toEqual({ previews: ['backoffice'] });
    await edit({ app: { id: 'backoffice', knowledgePreviews: false } });
    expect((await file())[0].knowledge).toBeUndefined();
    await expect(edit({ app: { id: 'backoffice', knowledgePreviews: 'sí' } })).rejects.toThrow(/sí o no/);
  });

  it('turns the bitácora on in the runs that change code, for the whole repo (#442)', async () => {
    await edit({ app: { id: 'backoffice', knowledgePreviews: true } });
    await edit({ knowledgeCode: true });
    expect((await file())[0].knowledge).toEqual({ previews: ['backoffice'], code: true });
    await edit({ app: { id: 'backoffice', knowledgePreviews: false } });
    expect((await file())[0].knowledge).toEqual({ code: true });
    await edit({ knowledgeCode: false });
    expect((await file())[0].knowledge).toBeUndefined();
    await expect(edit({ knowledgeCode: 'sí' })).rejects.toThrow(/sí o no/);
  });

  it("sets the automatic deploy's tag pattern (#353), only with picked PRs and a pattern that works", async () => {
    await edit({ deploy: { on: true } });
    await expect(edit({ deploy: { auto: 'v{major}.{minor}.{patch+1}' } })).rejects.toThrow(/Solo lo que elijas/);
    await expect(edit({ deploy: { selective: true, auto: 'v{major}.{minor}.{patch}' } })).rejects.toThrow(/subir algún número/);
    await edit({ deploy: { selective: true, auto: ' v{major}.{minor}.{patch+1} ' } });
    expect((await file())[0].deploy).toEqual({ selective: true, auto: { tag: 'v{major}.{minor}.{patch+1}' } });
    await edit({ deploy: { auto: null } });
    expect((await file())[0].deploy).toEqual({ selective: true });
  });

  it('sets how many tasks of the repo run at once, and back to the general one', async () => {
    await edit({ concurrency: 2 });
    expect((await file())[0].concurrency).toBe(2);
    await edit({ concurrency: null });
    expect((await file())[0].concurrency).toBeUndefined();
    await expect(edit({ concurrency: 0 })).rejects.toThrow(/entre 1 y 10/);
    await expect(edit({ concurrency: 2.5 })).rejects.toThrow(/entre 1 y 10/);
  });

  it("turns the auto-merge of ronin's PRs off and on, writing only the false", async () => {
    await edit({ autoMerge: false });
    expect((await file())[0].autoMerge).toBe(false);
    await edit({ autoMerge: true });
    expect((await file())[0].autoMerge).toBeUndefined();
    await expect(edit({ autoMerge: 'no' })).rejects.toThrow(/sí o no/);
  });

  it("refuses what isn't valid, and writes nothing then", async () => {
    const before = await file();
    await expect(edit({ baseRef: 'rama con espacios' })).rejects.toThrow(/rama base/);
    await expect(edit({ notifyTo: ['ana@x.com', 'otro@x.com'] })).rejects.toThrow(/solo se quitan/);
    await expect(editRepo('jefa', 'otro/repo', { baseRef: 'x' }, await loadRepos())).rejects.toThrow(/no está en ronin/);
    expect(await file()).toEqual(before);
  });

  it('keeps a manifest in ronin for the repo, checked like its own, and takes it out (#925)', async () => {
    const text = manifest({ run: 'npm run dev', url: 'http://localhost:3000', alias: 'tienda' });

    await edit({ appManifest: text });
    const saved = (await file())[0].appManifest;
    await expect(edit({ appManifest: '{"apps": []}' })).rejects.toThrow(/al menos una aplicación/);
    await expect(edit({ appManifest: '{"apps": {"tienda": {"steps": []}}}' })).rejects.toThrow(/formato anterior/);
    await expect(edit({ appManifest: manifest({ run: 'npm run dev', url: '3000' }) })).rejects.toThrow('apps.0.url: Tiene que empezar con http://localhost.');
    const unchanged = await edit({ appManifest: text });
    await edit({ appManifest: null });

    expect(saved).toMatchObject({ text, by: 'jefa' });
    expect(Number.isNaN(Date.parse(saved.at))).toBe(false);
    expect(unchanged).toEqual({ changed: 0 });
    expect((await file())[0].appManifest).toBeUndefined();
    expect((await readSettingsLog()).map((e) => [e.what, e.from, e.to])).toEqual(
      expect.arrayContaining([
        [`Repositorios · ${SC} · manifiesto guardado en ronin`, 'ninguno', 'con tienda'],
        [`Repositorios · ${SC} · manifiesto guardado en ronin`, 'con tienda', 'ninguno'],
      ]),
    );
  });

  it('keeps each version with who, why and when, and goes back to an earlier one (#925)', async () => {
    const text = (run: string) => manifest({ run, url: 'http://localhost:3000', alias: 'tienda' });
    await edit({ appManifest: text('npm run dev') });
    await edit({ appManifest: text('npm start'), why: 'Ahora arranca con npm start' });
    const first = (await file())[0].appManifest.history[0];

    await edit({ appManifestRevert: first.at });
    const kept = (await file())[0].appManifest;

    expect(first).toMatchObject({ text: text('npm run dev'), by: 'jefa', why: 'Editado en Ajustes' });
    expect(kept).toMatchObject({ text: text('npm run dev'), by: 'jefa', why: expect.stringContaining('Volver a la versión del') });
    expect(kept.history.map((h: { text: string; why: string }) => [h.text, h.why])).toEqual([
      [text('npm start'), 'Ahora arranca con npm start'],
      [text('npm run dev'), 'Editado en Ajustes'],
    ]);
    await expect(edit({ appManifestRevert: '2020-01-01T00:00:00.000Z' })).rejects.toThrow(/ya no está en el historial/);
  });

  it('keeps what is set for an app when its command or its alias changes, by its port (#1586)', async () => {
    await edit({
      appManifest: manifest({ run: 'npm run dev', url: 'http://localhost:3000', alias: 'backoffice' }, { run: 'npm start', url: 'http://localhost:4000' }),
    });
    await edit({ app: { id: 'backoffice', knowledgePreviews: true } });

    await edit({
      appManifest: manifest({ run: 'cd web && npm run dev', url: 'http://localhost:3000/login' }, { run: 'npm start', url: 'http://localhost:4000' }),
    });

    const saved = (await file())[0];
    expect(saved.portal.apps).toEqual({ 'npm run dev': { name: 'Backoffice' } });
    expect(saved.knowledge.previews).toEqual(['npm run dev']);
  });

  it('does not go back to a version of the format before this one (#1586)', async () => {
    const old = { text: '{"apps": {"tienda": {"steps": []}}}', by: 'ronin', at: '2026-12-01T10:00:00.000Z' };
    const entry = (await file())[0];
    await db
      .updateTable('projects')
      .set({ config: JSON.stringify({ ...entry, appManifest: old }) })
      .where('repo', '=', SC)
      .execute();
    await edit({ appManifest: manifest({ run: 'npm run dev', url: 'http://localhost:3000' }) });

    const back = edit({ appManifestRevert: old.at });

    await expect(back).rejects.toThrow(/formato anterior/);
  });

  it('only takes addresses off portal.notifyTo', async () => {
    await edit({ notifyTo: ['luis@x.com'] });
    expect((await file())[0].portal.notifyTo).toEqual(['luis@x.com']);
    await edit({ notifyTo: [] });
    expect((await file())[0].portal.notifyTo).toBeUndefined();
  });
});

describe.runIf(TEST_DATABASE_URL)('the sites its agents may go out to', () => {
  it('are kept in order and once each, and gone when none is left', async () => {
    await edit({ egressHosts: ['*.example.org', ' Docs.example.com', 'docs.example.com'] });
    const kept = (await file())[0].egressHosts;
    const log = await readSettingsLog();
    await edit({ egressHosts: [] });

    expect(kept).toEqual(['*.example.org', 'docs.example.com']);
    expect(JSON.stringify(log)).toContain('sitios permitidos');
    expect((await file())[0]).not.toHaveProperty('egressHosts');
  });

  it("aren't an address, a wildcard for everything or too many", async () => {
    await expect(edit({ egressHosts: ['https://docs.example.com/a'] })).rejects.toThrow('no es un sitio');
    await expect(edit({ egressHosts: ['*'] })).rejects.toThrow('no es un sitio');
    await expect(edit({ egressHosts: 'docs.example.com' })).rejects.toThrow('son una lista');
    await expect(edit({ egressHosts: Array.from({ length: 101 }, (_, i) => `s${i}.example.com`) })).rejects.toThrow('hasta 100');
    expect((await file())[0]).not.toHaveProperty('egressHosts');
  });

  it('are the only ones once the others are blocked, which only true turns on', async () => {
    await edit({ egressBlock: true });
    const on = (await file())[0].egressBlock;
    const log = await readSettingsLog();
    await edit({ egressBlock: false });

    expect(on).toBe(true);
    expect(JSON.stringify(log)).toContain('se bloquean');
    expect((await file())[0]).not.toHaveProperty('egressBlock');
    await expect(edit({ egressBlock: 'sí' })).rejects.toThrow('es sí o no');
  });

  it('are shown with the ones they went to, until those are allowed', async () => {
    await db.deleteFrom('egress_hosts').execute();
    await db
      .insertInto('egress_hosts')
      .values(['cdn.example.org', 'otro.example.net'].map((host) => ({ repo: SC, host, last_label: 'implement #1' })))
      .execute();
    await edit({ egressHosts: ['*.example.org'] });

    const view = (await reposView(await loadRepos())) as { repos: Array<{ egress: { allowed: string[]; seen: Array<{ host: string }> } }> };

    expect(view.repos[0].egress).toMatchObject({ allowed: ['*.example.org'], seen: [{ host: 'otro.example.net' }] });
    expect(view.repos[1].egress).toEqual({ blocks: false, allowed: [], seen: [] });
  });
});

describe.runIf(TEST_DATABASE_URL)('reposView', () => {
  it("lists each repo with its apps, its tracker's projects, and no key", async () => {
    const view = (await reposView(await loadRepos())) as {
      repos: Array<{ repo: string; linear: unknown; apps: Array<{ id: string; portal: boolean; inManifest: boolean }> }>;
    };
    expect(view.repos[0].linear).toEqual({ projects: ['Mejoras de backoffice'] });
    expect(JSON.stringify(view)).not.toContain('lin_x');
    // The API fallback is gone (#508): nothing of an Anthropic key is listed.
    expect(JSON.stringify(view)).not.toContain('ANTHROPIC_API_KEY');
    expect(JSON.stringify(view)).not.toContain('sk-ant-x');
    expect(view.repos[0].apps.map((a) => [a.id, a.portal])).toEqual([
      ['backoffice', true],
      ['tienda', false],
    ]);
  });

  it("says where the repo's apps come from: its own file and the one ronin keeps (#925)", async () => {
    const text = manifest({ run: 'npm run dev', url: 'http://localhost:3000', alias: 'tienda' });
    await editRepo('jefa', SC, { appManifest: text }, await loadRepos());

    const view = (await reposView(await loadRepos())) as { repos: Array<{ manifest: { own: string | null; stored: { text: string; by: string } | null } }> };

    expect(view.repos[0].manifest).toMatchObject({ own: null, stored: { text, by: 'jefa' } });
    expect(view.repos[1].manifest).toEqual({ own: null, stored: null, ref: 'origin/main', composeFiles: {} });
  });
});
