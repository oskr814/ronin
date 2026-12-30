import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = { previewPrepareDataAlways: false };
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/w' }),
}));
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: async (_file: string, args: string[]) => ({ stdout: args[0] === 'merge-base' ? 'base123\n' : '', stderr: '' }),
    fs: { mkdir: async () => {}, rm: async () => {}, readFile: async () => JSON.stringify(compose) },
  }),
}));
const exec = vi.fn();
const stackQuery = vi.fn();
vi.mock('@domains/runtime/services.js', () => ({ appStack: () => ({ exec }), stackQuery: (...args: unknown[]) => stackQuery(...args) }));
let compose: object | null = null;
vi.mock('@domains/runtime/app.js', () => ({ checkoutAgent: async () => null, appComposeFile: async () => (compose ? '/compose.json' : null) }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
vi.mock('@domains/knowledge/knowledge.js', () => ({ knowledgeForRun: async () => null, parseLearned: () => null, saveLearned: async () => {} }));
vi.mock('@platform/agents/workshop.js', () => ({ refreshWorkshop: async () => true }));

const { prepareData } = await import('../preview/data.js');
const { DataLoad } = await import('../preview/load.js');

const body = [
  '<details><summary>Cómo probar</summary>',
  '',
  '**Datos:**',
  '- Un cliente con 15 catálogos, 3 vencidos',
  '',
  '**Script de datos:**',
  '',
  '```sql',
  '-- servicio: db',
  '-- comando: psql -v ON_ERROR_STOP=1 -U app -d app',
  'BEGIN;',
  'COMMIT;',
  '```',
  '</details>',
].join('\n');
const pr = { title: 'feat: catálogos', body, base: 'main', headSha: 'head123', branch: 'ronin/1/slice-1' };
const session = {
  appName: 'backoffice',
  app: { path: 'apps/backoffice', steps: [] },
  dir: '/w/workshop-ronin-1-slice-1',
  baseUrl: 'http://127.0.0.1:4000',
  ctx: { ports: {}, port: {} },
  stateDir: '/w/state',
} as never;

describe('prepareData with the PR’s data script (#898, part 5b)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    compose = null;
  });

  it('runs the script as is, without an agent, and tells its «Datos»', async () => {
    // Arrange
    exec.mockResolvedValue({ exitCode: 0, output: 'BEGIN\nCOMMIT\n' });

    // Act
    const data = await prepareData({ prNumber: 7, pr, session });

    // Assert
    expect(exec).toHaveBeenCalledWith('db', 'psql -v ON_ERROR_STOP=1 -U app -d app', false, expect.stringContaining('BEGIN;'));
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(data).toEqual({ preparado: ['Un cliente con 15 catálogos, 3 vencidos'], noPreparado: [] });
  });

  it('hands the agent what the script printed when it failed', async () => {
    // Arrange
    exec.mockResolvedValue({ exitCode: 3, output: 'ERROR:  column "due" does not exist\n' });
    runAgentTask.mockResolvedValue('{"preparado": ["Un cliente con 15 catálogos"], "noPreparado": []}');

    // Act
    const data = await prepareData({ prNumber: 7, pr, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'prepare-preview-data', scriptFailure: 'ERROR:  column "due" does not exist\n' });
    expect(data).toEqual({ preparado: ['Un cliente con 15 catálogos'], noPreparado: [] });
  });

  it('leaves the script to the agent when the requester asked for more', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('{"preparado": [], "noPreparado": []}');

    // Act
    await prepareData({ prNumber: 7, pr, session, instruction: 'que haya 40 catálogos' });

    // Assert
    expect(exec).not.toHaveBeenCalled();
    expect(runAgentTask.mock.calls[0][0]).not.toHaveProperty('scriptFailure');
  });
});

const seedOnlyBody = [
  '<details><summary>Cómo probar</summary>',
  '',
  '**Datos:**',
  'Los del seed base.',
  '',
  '**Pasos:**',
  '1. Abrir /pedidos.',
  '</details>',
].join('\n');

describe('prepareData when the base seed is enough', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    compose = null;
    config.previewPrepareDataAlways = false;
  });

  it('runs no agent and says so', async () => {
    // Arrange
    const seedPr = { ...pr, body: seedOnlyBody };

    // Act
    const data = await prepareData({ prNumber: 7, pr: seedPr, session });

    // Assert
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(data).toEqual({ preparado: [], noPreparado: [], seedOnly: true });
  });

  it('runs the agent when the requester asked for something', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('{"preparado": ["Un pedido vencido"], "noPreparado": []}');

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: seedOnlyBody }, session, instruction: 'un pedido vencido' });

    // Assert
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'prepare-preview-data' });
    expect(data).toEqual({ preparado: ['Un pedido vencido'], noPreparado: [] });
  });

  it('runs the agent anyway when it is set to always', async () => {
    // Arrange
    config.previewPrepareDataAlways = true;
    runAgentTask.mockResolvedValue('{"preparado": [], "noPreparado": []}');

    // Act
    await prepareData({ prNumber: 7, pr: { ...pr, body: seedOnlyBody }, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
  });

  it('runs no agent when the PR has no «Cómo probar» (#1586)', async () => {
    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: 'Arregla el filtro de pedidos.' }, session });

    // Assert
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(data).toMatchObject({ seedOnly: true });
  });
});

describe('prepareData written in one go (#1586)', () => {
  type Told = { onText: (text: string) => void; signal: AbortSignal };
  const steps = '## Cómo probar\n\n**Datos:**\n- Un pedido vencido\n\n**Pasos:**\n1. Abrir /pedidos.';
  const structure = { columns: [['public', 'pedidos', 'id', 'integer', true, null]], rules: [], enums: [] };
  const ran = () => stackQuery.mock.calls.filter(([, , command]) => command.includes(' -1')).map(([, , , sql]) => sql as string);

  beforeEach(() => {
    vi.clearAllMocks();
    runAgentTask.mockReset();
    config.previewPrepareDataAlways = false;
    compose = { services: { db: { image: 'postgres:17' }, web: { image: 'nginx' } } };
    stackQuery.mockImplementation(async (_dir: string, _service: string, command: string, sql: string) => {
      if (command.includes(' -At')) return { exitCode: 0, output: sql.includes('pg_class') ? JSON.stringify(structure) : '["public","pedidos",0,null]' };

      return sql.includes('MALO') ? { exitCode: 3, output: 'ERROR:  no existe la columna\nLINE 1' } : { exitCode: 0, output: '' };
    });
  });

  it('runs each piece the agent wrote and tells them with their screen', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('-- dato: Un pedido vencido | Pedidos\nINSERT 1;\n-- no: El correo: falta un servicio externo');

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ type: 'write-preview-data', sheet: expect.stringContaining('## pedidos (0 filas)') });
    expect(ran()).toEqual([expect.stringContaining('INSERT 1;')]);
    expect(data).toEqual({ preparado: ['Un pedido vencido (Pedidos)'], noPreparado: ['El correo: falta un servicio externo'] });
  });

  it('tells first the tenant the app opens, and what fixes it', async () => {
    // Arrange
    const alike = { ...structure, columns: ['alfa', 'demo'].map((name) => [`tenant_${name}`, 'pedidos', 'id', 'integer', true, null]) };
    stackQuery.mockImplementation(async (_dir: string, _service: string, _command: string, sql: string) => ({
      exitCode: 0,
      output: sql.includes('pg_class') ? JSON.stringify(alike) : '["tenant_demo","pedidos",0,null]',
    }));
    runAgentTask.mockResolvedValue('-- nada');
    const app = { path: 'apps/web', steps: [{ start: 'cd apps/web && VITE_TENANT=demo pnpm dev', name: 'web' }] };

    // Act
    await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session: { dir: '/w/preview-pr-7', appName: 'web', app } as unknown as typeof session });

    // Assert
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({
      settings: ['VITE_TENANT=demo'],
      sheet: expect.stringContaining('# esquema "tenant_demo" (la misma forma en: tenant_alfa)'),
    });
  });

  it('gives back once what failed, and keeps the rest', async () => {
    // Arrange
    runAgentTask.mockResolvedValueOnce('-- dato: a\nINSERT 1;\n-- dato: b\nMALO;').mockResolvedValueOnce('-- dato: b\nINSERT 2;');

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(2);
    expect(runAgentTask.mock.calls[1][0].retry.failed).toEqual([{ piece: { what: 'b', sql: 'MALO;' }, error: 'ERROR:  no existe la columna\nLINE 1' }]);
    expect(data).toEqual({ preparado: ['a', 'b'], noPreparado: [] });
  });

  it('says what could not be prepared when it fails again', async () => {
    // Arrange
    runAgentTask.mockResolvedValue('-- dato: b\nMALO;');

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session });

    // Assert
    expect(runAgentTask).toHaveBeenCalledTimes(2);
    expect(data).toEqual({ preparado: [], noPreparado: ['b: no existe la columna'] });
  });

  it('runs a piece as soon as it is whole, with the rest still being written', async () => {
    // Arrange
    const load = new DataLoad();
    const first = '-- van: a\n-- van: b\n-- dato: a | Pedidos | /pedidos\nINSERT 1;\n-- dato: b\n';
    runAgentTask.mockImplementation(async ({ onText }: Told) => {
      onText(first);
      await vi.waitFor(() => expect(load.rows.map((r) => r.state)).toEqual(['done', 'waiting']));
      expect(ran()).toHaveLength(1);

      return `${first}INSERT 2;`;
    });

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session, load });

    // Assert
    expect(ran()).toHaveLength(2);
    expect(load.rows).toMatchObject([
      { what: 'a', state: 'done', where: { label: 'Pedidos', path: '/pedidos' } },
      { what: 'b', state: 'done' },
    ]);
    expect(data).toEqual({ preparado: ['a (Pedidos)', 'b'], noPreparado: [] });
  });

  it('stays with what is in when it is stopped, and the agent goes', async () => {
    // Arrange
    const load = new DataLoad();
    runAgentTask.mockImplementation(async ({ onText, signal }: Told) => {
      onText('-- van: a\n-- van: b\n-- dato: a\nINSERT 1;\n-- dato: b\nINSERT');
      await vi.waitFor(() => expect(load.rows[0]!.state).toBe('done'));
      load.stop('stop');
      expect(signal.aborted).toBe(true);
      throw new Error('se detuvo');
    });

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session, load });

    // Assert
    expect(data).toEqual({ preparado: ['a'], noPreparado: [] });
    expect(load.rows.map((r) => r.what)).toEqual(['a']);
    expect(load.left).toEqual(['b']);
  });

  it('keeps what is in when the agent fails halfway, and says what is missing', async () => {
    // Arrange
    const load = new DataLoad();
    runAgentTask.mockImplementation(async ({ onText }: Told) => {
      onText('-- van: a\n-- van: b\n-- dato: a\nINSERT 1;\n-- dato: b\nINSERT');
      throw new Error('se acabó el tiempo');
    });

    // Act
    const data = await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session, load });

    // Assert
    expect(data).toEqual({ preparado: ['a'], noPreparado: ['b: se acabó el tiempo'] });
    expect(load.rows).toMatchObject([{ state: 'done' }, { what: 'b', state: 'failed', final: true, why: 'se acabó el tiempo' }]);
  });

  it('leaves in its row what failed twice, to try it again', async () => {
    // Arrange
    const load = new DataLoad();
    runAgentTask.mockResolvedValue('-- dato: a\nINSERT 1;\n-- dato: b\nMALO;');

    // Act
    await prepareData({ prNumber: 7, pr: { ...pr, body: steps }, session, load });

    // Assert
    const [, row] = load.rows;
    expect(row).toMatchObject({ what: 'b', state: 'failed', why: 'no existe la columna' });
    expect(load.failed[row!.id]).toMatchObject({ piece: { what: 'b', sql: 'MALO;' } });
    // Written again with the one put right, it doesn't go in twice.
    expect(ran().filter((sql) => sql.includes('INSERT 1;'))).toHaveLength(1);
  });
});
