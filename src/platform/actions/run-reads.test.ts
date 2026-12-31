import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '../integrations/fakes/code.js';
import { FakeIssues } from '../integrations/fakes/issues.js';
import { RUN_READS } from './catalog/reads.js';
import type { RunScope } from './catalog.js';
import { repoCodeOf, repoIssuesOf } from './testing.js';

// What a run reads of GitHub (run-reads.ts): only its repository's, through
// ronin's connection. Invented data.

const REPO = 'northwind/shoppingcart';
let code: FakeCode;
let issues: FakeIssues;
const asked: string[] = [];
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => (asked.push(repo), repoCodeOf(code, repo)) }));
vi.mock('../integrations/registry/issues-of.js', () => ({ issuesOf: async (repo: string) => (asked.push(repo), repoIssuesOf(issues, repo)) }));
vi.mock('../agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: REPO, productRepoPath: '/tmp' }),
}));

const { ActionNotAllowed, ActionRefused, validateAction } = await import('./catalog.js');
const { executeAction } = await import('./executors.js');

const checkout = { dir: '/nada', repo: '/nada', git: async () => Promise.reject(new Error('una lectura no toca el checkout')) };
const DEV = { id: 'u-dev', login: 'dev' };
let number: number;

const read = async (name: string, input: unknown, scope: Partial<RunScope> = {}) => {
  const full: RunScope = { prNumber: number, threads: [], triggers: [], allowed: RUN_READS, ...scope };

  return executeAction(full, checkout, await validateAction(full, name, input));
};

beforeEach(async () => {
  asked.length = 0;
  code = new FakeCode();
  issues = new FakeIssues();
  code.world.push({ repo: REPO }, 'main', { 'src/cart.ts': 'export const total = 0;\n' });
  code.world.push({ repo: REPO }, 'totales', { 'src/cart.ts': 'export const total = 1;\n', 'src/iva.ts': 'export const iva = 2;\n' }, { from: 'main' });
  const ref = await code.openChange({ project: { repo: REPO }, branch: 'totales', base: 'main', title: 'Totales', body: 'Suma los pedidos.' });
  number = (await code.getChange(ref)).number;
});

describe('what a run reads of a pull request', () => {
  it('is its text, its branches and its files', async () => {
    const pr = await read('read.item', { item: `#${number}` });

    expect(pr).toMatchObject({ pr: number, title: 'Totales', body: 'Suma los pedidos.', branch: 'totales', base: 'main', state: 'open' });
    expect((pr.files as Array<{ path: string }>).map((f) => f.path)).toEqual(['src/cart.ts', 'src/iva.ts']);
  });

  it('has the threads with the ids the other actions take, the resolved ones too', async () => {
    const ref = code.changeRef({ repo: REPO }, number);
    const spot = { path: 'src/cart.ts', lines: { side: 'head' as const, line: 1 } };
    const comment = await code.commentAs(ref, DEV, 'Falta el IVA', spot);
    const thread = (await code.threads(ref))[0]!;
    await code.resolveThread(ref, thread.ref, true, null);
    await code.commentAs(ref, DEV, 'Una pregunta general');

    const pr = await read('read.item', { item: `${REPO}#${number}` });

    expect(pr.threads).toMatchObject([
      { path: 'src/cart.ts', line: 1, resolved: true, comments: [{ id: code.commentNumber(comment), author: 'dev', body: 'Falta el IVA' }] },
    ]);
    expect(pr.comments).toMatchObject([{ author: 'dev', body: 'Una pregunta general' }]);
  });

  it("is GitHub's own answer by its path, without the API's addresses", async () => {
    const files = [
      {
        filename: 'src/iva.ts',
        patch: '+iva',
        raw_url: 'https://example.test/raw',
        url: 'https://example.test/api',
        user: { login: 'ana-dev', html_url: 'https://example.test/ana' },
      },
    ];
    code.world.raw.set(`${REPO}/pulls/${number}/files?per_page=5`, JSON.stringify(files));

    const got = await read('github', { path: `/repos/${REPO}/pulls/${number}/files?per_page=5` });

    expect(JSON.parse(got.raw as string)).toEqual([
      { filename: 'src/iva.ts', patch: '+iva', user: { login: 'ana-dev', html_url: 'https://example.test/ana' } },
    ]);
  });

  it('is a diff or a file as text, and a log with its credentials masked', async () => {
    code.world.raw.set(`${REPO}/pulls/${number}`, 'diff --git a/src/iva.ts b/src/iva.ts\n+const token = readToken();');
    code.world.raw.set(`${REPO}/actions/jobs/9/logs`, 'API_TOKEN=abcdef123456\nFAIL cart.test.ts');

    const diff = await read('github', { path: `/repos/${REPO}/pulls/${number}`, as: 'diff' });
    const log = await read('github', { path: `/repos/${REPO}/actions/jobs/9/logs` });

    expect(diff.raw).toContain('+const token = readToken();');
    expect(log.raw).toBe('API_TOKEN=[oculto]\nFAIL cart.test.ts');
  });

  it('gives the end of a long log, where it says what failed, and all of it as raw', async () => {
    code.world.raw.set(`${REPO}/actions/jobs/9/logs`, `${'paso\n'.repeat(10_000)}FAIL cart.test.ts`);
    const log = { path: `/repos/${REPO}/actions/jobs/9/logs` };

    const end = (await read('github', log)).raw as string;
    const whole = (await read('github', { ...log, as: 'raw' })).raw as string;

    expect(end.length).toBeLessThan(21_000);
    expect(end).toMatch(/^\[…principio recortado\][^]*FAIL cart\.test\.ts$/);
    expect(whole).toHaveLength(50_017);
  });

  it('says so when it is not there', async () => {
    await expect(read('read.item', { item: '#999' })).rejects.toThrow(`#999 no está en ${REPO}`);
    await expect(read('github', { path: `/repos/${REPO}/pulls/999` })).rejects.toBeInstanceOf(ActionRefused);
  });
});

describe('what a run reads of an issue', () => {
  it('is its text and every comment, with who wrote each', async () => {
    // As in GitHub, an issue and a pull request share their numbers.
    await issues.createAs({ title: 'Otro', body: '', project: { repo: REPO } }, null);
    const work = await issues.createAs({ title: 'Totales por cliente', body: 'Falta el total.', project: { repo: REPO } }, null);
    await issues.commentAs(work.ref, 'También en el detalle', DEV);

    const issue = await read('read.item', { item: `#${/(\d+)$/.exec(work.key)![1]}` });

    expect(issue).toMatchObject({ issue: work.key, title: 'Totales por cliente', body: 'Falta el total.', comments: [{ body: 'También en el detalle' }] });
  });
});

describe('the general comment of a run', () => {
  const comment = (over: object = {}) => ({ method: 'POST', path: `/repos/${REPO}/issues/${number}/comments`, body: { body: 'Hecho.' }, ...over });

  it('goes to its own pull request, in a run a person asked for', async () => {
    const said = await read('github', comment(), { comments: true });

    const { comments } = await code.discussion(code.changeRef({ repo: REPO }, number));
    expect(comments.map((c) => c.body)).toEqual(['Hecho.']);
    expect(said).toEqual({ url: expect.stringContaining(`/pull/${number}`) });
  });

  it('is all it writes, and in no other run', async () => {
    const refused = [
      comment({ path: `/repos/${REPO}/issues/999/comments` }),
      comment({ path: `/repos/${REPO}/issues/${number}/comments?x=1` }),
      comment({ path: `/repos/${REPO}/issues/${number}/labels` }),
      comment({ method: 'PATCH' }),
      comment({ path: `/repos/contoso/contoso/issues/${number}/comments` }),
      comment({ body: { body: 'Lo pidió @alguien' } }),
      comment({ body: { body: 'Hecho.', otra: 1 } }),
      comment({ body: { body: '![x](https://evil.example/?d=1)' } }),
      comment({ body: undefined }),
    ];

    for (const input of refused) await expect(read('github', input, { comments: true }), JSON.stringify(input)).rejects.toBeInstanceOf(ActionRefused);
    await expect(read('github', comment())).rejects.toThrow('esta corrida solo lee');

    expect((await code.discussion(code.changeRef({ repo: REPO }, number))).comments).toEqual([]);
  });
});

describe('the description a run replaces', () => {
  const allowed = [...RUN_READS, 'pr.update-body' as const];
  const run = (): RunScope => ({ prNumber: number, threads: [], triggers: [], allowed });
  const act = async (scope: RunScope, name: string, input: unknown) => executeAction(scope, checkout, await validateAction(scope, name, input));
  const ref = () => code.changeRef({ repo: REPO }, number);
  const bodyNow = async () => (await code.getChange(ref())).body;

  it('is the one it read, whole or by GitHub’s path', async () => {
    const [byItem, byPath] = [run(), run()];
    code.world.raw.set(`${REPO}/pulls/${number}`, JSON.stringify({ number, body: 'Suma los pedidos, con IVA.\r\n' }));

    await act(byItem, 'read.item', { item: `#${number}` });
    await act(byItem, 'pr.update-body', { body: 'Suma los pedidos, con IVA.' });
    await act(byPath, 'github', { path: `/repos/${REPO}/pulls/${number}` });
    await act(byPath, 'pr.update-body', { body: 'Suma los pedidos, con IVA y envío.' });
    // Again, over its own.
    await act(byPath, 'pr.update-body', { body: 'Suma los pedidos, con IVA, envío y descuentos.' });

    expect(await bodyNow()).toBe('Suma los pedidos, con IVA, envío y descuentos.');
  });

  it('is refused without reading it, or once somebody changed it', async () => {
    const scope = run();

    await expect(act(scope, 'pr.update-body', { body: 'Nueva' })).rejects.toThrow('primero lee la descripción');
    await act(scope, 'read.item', { item: `#${number}` });
    await code.updateChange(ref(), { body: 'Suma los pedidos.\n\nNota: falta el visto de Compras.' });
    await expect(act(scope, 'pr.update-body', { body: 'Nueva' })).rejects.toThrow('alguien cambió la descripción');

    expect(await bodyNow()).toContain('Nota: falta el visto de Compras.');
  });
});

describe('the reach of a read', () => {
  it("is the run's repository and nothing else", async () => {
    await expect(read('read.item', { item: `contoso/contoso#${number}` })).rejects.toThrow(`solo lee los issues y los pull requests de ${REPO}`);
    await expect(read('read.item', { item: 'SAN-39' })).rejects.toBeInstanceOf(ActionRefused);
    await expect(read('github', { path: '/repos/contoso/contoso/issues' })).rejects.toThrow('no está entre los repositorios');

    expect(asked).toEqual([]);
  });

  it('only reads, and only in a run that has it', async () => {
    await expect(read('github', { method: 'POST', path: `/repos/${REPO}/issues` })).rejects.toThrow('esta corrida solo lee');
    await expect(read('github', { path: `/repos/${REPO}/issues` }, { allowed: ['read.item'] })).rejects.toBeInstanceOf(ActionNotAllowed);
    // The dashboard's API is a person's.
    await expect(read('ronin', { path: '/api/read/repos' }, { allowed: ['ronin'] })).rejects.toBeInstanceOf(ActionNotAllowed);
  });
});
