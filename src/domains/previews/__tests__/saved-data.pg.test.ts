import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

// The SQL of a preview's data, kept in ronin (#1586). Invented data.

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
vi.mock('@platform/config/config.js', () => ({ config: { previewPrepareDataAlways: false } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/w' }),
}));
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: async () => ({ stdout: '', stderr: '' }),
    fs: { mkdir: async () => {}, rm: async () => {}, readFile: async () => JSON.stringify({ services: { db: { image: 'postgres:17' } } }) },
  }),
}));
const stackQuery = vi.fn();
vi.mock('@domains/runtime/services.js', () => ({ appStack: vi.fn(), stackQuery: (...args: unknown[]) => stackQuery(...args) }));
vi.mock('@domains/runtime/app.js', () => ({ checkoutAgent: async () => null, appComposeFile: async () => '/compose.json' }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
vi.mock('@domains/knowledge/knowledge.js', () => ({ knowledgeForRun: async () => null, parseLearned: () => null, saveLearned: async () => {} }));
vi.mock('@platform/agents/workshop.js', () => ({ refreshWorkshop: async () => true }));

const { prepareData, seedOnlyData } = await import('../preview/data.js');
const { addToSaved, dropSavedData, savedData, savedDataPrs, writtenBy } = await import('../preview/saved.js');

const body = (datos: string) => `## Cómo probar\n\n**Datos:**\n${datos}\n\n**Pasos:**\n1. Abrir /pedidos.`;
const pr = (datos = '- Un pedido vencido') => ({ title: 't', body: body(datos), base: 'main', headSha: 'abc', branch: 'b' });
const session = {
  appName: 'web',
  app: { path: 'apps/web', users: [], steps: [] },
  dir: '/w/x',
  baseUrl: 'http://127.0.0.1:4000',
  ctx: { ports: {}, port: {} },
  stateDir: '/w/state',
} as never;
const prepare = (more: object = {}) => prepareData({ prNumber: 7, pr: pr(), session, ...more });
const structure = JSON.stringify({ columns: [['public', 'pedidos', 'id', 'integer', true, null]], rules: [], enums: [] });
const ran = () => stackQuery.mock.calls.filter(([, , command]) => !command.includes(' -At')).map(([, , , sql]) => (sql as string).split('\n').at(-2) ?? sql);

describe.skipIf(!TEST_DATABASE_URL)('the SQL kept of a preview', () => {
  let drop: () => Promise<void> = async () => {};
  let broken = '';

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    vi.clearAllMocks();
    runAgentTask.mockReset();
    broken = '';
    await db!.deleteFrom('preview_data').execute();
    stackQuery.mockImplementation(async (_dir: string, _service: string, command: string, sql: string) => {
      if (command.includes(' -At')) return { exitCode: 0, output: sql.includes('pg_class') ? structure : '["public","pedidos",0,null]' };

      return broken && sql.includes(broken) ? { exitCode: 3, output: 'ERROR:  falla' } : { exitCode: 0, output: 'INSERT 0 1' };
    });
  });

  it('runs again without an agent when the preview comes up from scratch', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('-- dato: Un pedido vencido | Pedidos\nINSERT 1;');
    const first = await prepare();
    stackQuery.mockClear();

    // Act
    const second = await prepare();

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(ran()).toEqual(['INSERT 1;']);
    expect(second).toEqual(first);
  });

  it('is written again when the steps change, or something else is asked', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('-- dato: a\nINSERT 1;');
    await prepare();

    // Act
    await prepare({ pr: pr('- Dos pedidos vencidos') });
    await prepare({ pr: pr('- Dos pedidos vencidos'), instruction: 'que sean 40' });
    await prepare({ pr: pr('- Dos pedidos vencidos') });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(3);
  });

  it('gives the agent only what fails now, and keeps it put right', async () => {
    // Arrange
    runAgentTask.mockResolvedValueOnce('-- dato: a\nINSERT 1;\n-- dato: b\nINSERT 2;').mockResolvedValueOnce('-- dato: b\nINSERT 3;');
    await prepare();
    broken = 'INSERT 2;';

    // Act
    const data = await prepare();

    // Assert
    expect(runAgentTask.mock.calls[1][0].retry.failed).toEqual([{ piece: { what: 'b', sql: 'INSERT 2;' }, error: 'ERROR:  falla' }]);
    expect(data).toEqual({ preparado: ['a', 'b'], noPreparado: [] });
    expect((await savedData(7, 'web'))!.entries.map((e) => e.sql)).toEqual(['INSERT 1;', 'INSERT 3;']);
  });

  it('brings back what the chat changed, also on a PR that only needs the base seed', async () => {
    // Arrange
    const seedOnly = pr('Los del seed base.');
    const before = await seedOnlyData(7, 'web', seedOnly.body);
    await addToSaved(7, 'web', [{ sql: 'UPDATE 9;', via: { service: 'db', command: 'psql -U app', oneOff: false } }]);

    // Act
    const after = await seedOnlyData(7, 'web', seedOnly.body);
    const data = await prepare({ pr: seedOnly });

    // Assert
    expect(before).toMatchObject({ seedOnly: true });
    expect(after).toBeNull();
    expect(stackQuery).toHaveBeenCalledWith('/w/x', 'db', 'psql -U app', 'UPDATE 9;', false);
    expect(data).toEqual({ preparado: ['Lo que se cambió desde el chat'], noPreparado: [] });
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('adds what changes afterwards, in order, and goes with the PR', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('-- dato: a\nINSERT 1;');
    await prepare();

    // Act
    await addToSaved(7, 'web', [{ what: 'c', sql: 'UPDATE 2;' }], { preparado: ['a', 'c'], noPreparado: [] });
    const saved = await savedData(7, 'web');
    const prs = await savedDataPrs();
    await dropSavedData([7]);

    // Assert
    expect(saved!.entries.map((e) => e.sql)).toEqual(['INSERT 1;', 'UPDATE 2;']);
    expect(saved!.data).toEqual({ preparado: ['a', 'c'], noPreparado: [] });
    expect(prs).toEqual([7]);
    expect(await savedData(7, 'web')).toBeNull();
  });
});

describe('writtenBy', () => {
  const run = (command: string, stdin?: string) => writtenBy({ service: 'db', command, oneOff: false, ...(stdin ? { stdin } : {}) });

  it('keeps the SQL that changed something', () => {
    expect(run('psql -U app', 'UPDATE pedidos\nSET vence = now();')).toMatchObject({ sql: 'UPDATE pedidos\nSET vence = now();' });
    expect(run(`psql -c "delete from pedidos where id = 1"`)).toMatchObject({ sql: '', via: { service: 'db' } });
  });

  it('leaves out what only reads, what was undone and what is not SQL', () => {
    expect(run('psql -U app', 'SELECT updated_at FROM pedidos; -- insert into')).toBeNull();
    expect(run('psql -U app', 'BEGIN; DELETE FROM pedidos; ROLLBACK;')).toBeNull();
    expect(run('curl -X POST http://api/insert')).toBeNull();
  });
});
