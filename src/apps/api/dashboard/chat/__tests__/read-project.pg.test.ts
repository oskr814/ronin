import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { commitSpecCheckout, ensureSpecRepo, specCheckout, startSpecBranch, takeSpecHead } from '@platform/git/spec-repo.js';
import type { ExternalProject } from '@platform/integrations/contract/projects.js';
import type { Access } from '@domains/access/types.js';
import { saveProject } from '@domains/model/projects/store.js';
import { approveLocalSpec } from '@domains/spec/approve.js';
import { folderInRepo, localBranchOf } from '@domains/spec/local.js';
import { createSession, getSession, updateSession } from '@domains/spec/store.js';

// A project read from the chat, on a real database and a real specs git:
// what its page shows, and the approved spec it came from.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'contoso/contoso' }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: vi.fn() }));

const { readProject, PROJECT_NOT_SEEN } = await import('../actions/read-project.js');

const person = (...repos: string[]) => ({
  session: { login: 'ana-dev', token: 't' },
  access: { admin: false, repos: repos.map((repo) => ({ repo, role: 'lectura' })) } as Access,
});

describe.skipIf(!TEST_DATABASE_URL)('read.project', () => {
  const specsBefore = config.specsDir;
  let root: string;
  let drop: () => Promise<void>;
  let workspace: string;
  let connection: string;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    (config as { specsDir: string }).specsDir = specsBefore;
    rmSync(root, { recursive: true, force: true });
    await drop();
  });

  beforeEach(async () => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'read-project-'));
    (config as { specsDir: string }).specsDir = join(root, 'specs');
    for (const table of ['spec_sessions', 'tracker_projects', 'workspaces', 'connections'] as const) await db!.deleteFrom(table).execute();
    connection = (
      await db!
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: connection, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  });

  const child = (key: string, title: string, done: boolean): ExternalProject['children'][number] => ({
    ref: { connectionId: connection, kind: 'work', id: `id-${key}` },
    key,
    title,
    url: `https://tracker.example.com/${key}`,
    stateName: done ? 'Done' : 'Todo',
    open: !done,
    done,
    changes: done ? [{ url: `https://github.com/${REPO}/pull/41`, number: 41, state: 'merged', author: 'ronin-agent' }] : [],
  });

  // The project Linear has for a spec: the spec's issue and its parts.
  const project = async () =>
    (
      await saveProject(
        db!,
        { workspaceId: workspace, repo: REPO },
        {
          ref: { connectionId: connection, kind: 'project', id: 'p-1' },
          kind: 'project',
          key: null,
          title: 'Descuentos por volumen',
          body: 'El spec aprobado',
          stateName: 'En curso',
          open: true,
          closedReason: null,
          url: 'https://tracker.example.com/p-1',
          children: [child('PROJ-11', 'Descuentos', false), child('PROJ-12', 'La tabla', true), child('PROJ-13', 'La pantalla', false)],
        },
      )
    ).id;

  async function approved(repo: string, files: Record<string, string>): Promise<void> {
    const made = await createSession(db!, {
      repo,
      issue: 'proj-11',
      issueNumber: null,
      issueKey: 'PROJ-11',
      workId: null,
      item: 'tienda/PROJ-11',
      appName: null,
      requestedBy: 'ana-dev',
      branch: 'spec/proj-11',
      specDir: '.ronin-spec/shoppingcart/2026-12-21-descuentos',
      specRepo: '7',
    });
    const git = await ensureSpecRepo('7');
    const branch = localBranchOf(made.id);
    const base = await startSpecBranch(git, branch);
    const checkout = await specCheckout(git, branch, join(root, made.id), null);
    const folder = folderInRepo(made.specDir);
    mkdirSync(join(checkout.dir, folder), { recursive: true });
    for (const [path, text] of Object.entries(files)) writeFileSync(join(checkout.dir, folder, path), text);
    await commitSpecCheckout(checkout, folder, 'Borrador');
    await updateSession(db!, made.id, { status: 'idle', baseSha: base, headSha: await takeSpecHead(git, branch, checkout, base) });
    await approveLocalSpec(db!, (await getSession(db!, made.id))!, 'ana-dev');
  }

  it('gives what its page shows, with its issues and the text of its approved spec, the spec first', async () => {
    // Arrange
    const id = await project();
    await approved(REPO, { 'design.md': '# Cómo\n', 'spec.md': '# Descuentos por volumen\n', 'prototipo.html': '<p>1</p>' });

    // Act
    const read = await readProject(person(REPO), id);

    // Assert
    expect(read).toMatchObject({
      result: {
        project: id,
        link: `/proyectos/${id}`,
        repo: REPO,
        title: 'Descuentos por volumen',
        body: 'El spec aprobado',
        issues: [
          { key: 'PROJ-11', state: 'Todo' },
          { key: 'PROJ-12', done: true, changes: [{ number: 41, state: 'merged' }] },
          { key: 'PROJ-13', done: false },
        ],
      },
    });
    expect('result' in read && read.result.specs).toEqual([
      {
        issue: 'PROJ-11',
        repo: REPO,
        files: [
          { path: 'spec.md', content: '# Descuentos por volumen\n' },
          { path: 'design.md', content: '# Cómo\n' },
        ],
      },
    ]);
  });

  it("still gives the project when its spec can't be read, and says so", async () => {
    // Arrange
    const id = await project();
    await approved(REPO, { 'spec.md': '# Descuentos\n' });
    rmSync(join(root, 'specs'), { recursive: true, force: true });

    // Act
    const read = await readProject(person(REPO), id);

    // Assert
    expect(read).toMatchObject({ result: { title: 'Descuentos por volumen', specs: [{ issue: 'PROJ-11', error: 'No se pudo leer el texto de este spec.' }] } });
  });

  it("refuses a project of a repository they don't see, as one that isn't there, and leaves out a spec of one", async () => {
    // Arrange
    const id = await project();
    await approved(OTHER, { 'spec.md': '# Reservado\n' });

    // Act
    const hidden = await readProject(person(OTHER), id);
    const missing = await readProject(person(REPO), '999999');
    const seen = await readProject(person(REPO), id);

    // Assert
    expect([hidden, missing]).toEqual([{ why: PROJECT_NOT_SEEN }, { why: PROJECT_NOT_SEEN }]);
    expect(seen).toMatchObject({ result: { specs: [] } });
  });
});
