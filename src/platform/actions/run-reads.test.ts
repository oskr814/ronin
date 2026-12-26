import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '../integrations/fakes/code.js';
import { FakeIssues } from '../integrations/fakes/issues.js';
import { isChatAction } from './catalog/chat.js';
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

const { ActionNotAllowed, validateAction } = await import('./catalog.js');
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
  it("is the run's own without a number, with its files and no conversation unless asked", async () => {
    const pr = await read('pr.read', {});

    expect(pr).toMatchObject({ pr: number, title: 'Totales', body: 'Suma los pedidos.', branch: 'totales', base: 'main', state: 'open' });
    expect((pr.files as Array<{ path: string }>).map((f) => f.path)).toEqual(['src/cart.ts', 'src/iva.ts']);
    expect(pr).not.toHaveProperty('threads');
  });

  it('has the threads with the ids the other actions take, the resolved ones too', async () => {
    const ref = code.changeRef({ repo: REPO }, number);
    const spot = { path: 'src/cart.ts', lines: { side: 'head' as const, line: 1 } };
    const comment = await code.commentAs(ref, DEV, 'Falta el IVA', spot);
    const thread = (await code.threads(ref))[0]!;
    await code.resolveThread(ref, thread.ref, true, null);
    await code.commentAs(ref, DEV, 'Una pregunta general');

    const pr = await read('pr.read', { comments: true });

    expect(pr.threads).toMatchObject([
      { path: 'src/cart.ts', line: 1, resolved: true, comments: [{ id: code.commentNumber(comment), author: 'dev', body: 'Falta el IVA' }] },
    ]);
    expect(pr.comments).toMatchObject([{ author: 'dev', body: 'Una pregunta general' }]);
  });

  it('shows its diff as text, whole or of one file', async () => {
    const whole = await read('pr.diff', { number });
    const one = await read('pr.diff', { path: 'src/iva.ts' });

    expect(whole.output).toContain('diff --git a/src/cart.ts b/src/cart.ts');
    expect(one.output).toContain('src/iva.ts');
    expect(one.output).not.toContain('src/cart.ts');
    await expect(read('pr.diff', { path: 'src/otro.ts' })).rejects.toThrow('no cambia src/otro.ts');
  });

  it('gives its checks and the end of the log of the failed ones', async () => {
    code.world.setCheck(code.changeRef({ repo: REPO }, number), 'test', 'failure', undefined, undefined, 'FAIL cart.test.ts');

    const checks = await read('pr.checks', {});

    expect(checks).toMatchObject({ checks: [{ name: 'test', state: 'failure' }], failed: [{ name: 'test', log: 'FAIL cart.test.ts' }] });
  });

  it('says so when it is not there, or the run has none', async () => {
    await expect(read('pr.read', { number: 999 })).rejects.toThrow(`el PR #999 no está en ${REPO}`);
    await expect(read('pr.read', {}, { prNumber: undefined })).rejects.toThrow('no tiene un PR');
  });
});

describe('what a run reads of an issue', () => {
  it('is its text and every comment, with who wrote each', async () => {
    const work = await issues.createAs({ title: 'Totales por cliente', body: 'Falta el total.', project: { repo: REPO } }, null);
    await issues.commentAs(work.ref, 'También en el detalle', DEV);

    const issue = await read('issue.read', { number: Number(/(\d+)$/.exec(work.key)![1]) });

    expect(issue).toMatchObject({ issue: work.key, title: 'Totales por cliente', body: 'Falta el total.', comments: [{ body: 'También en el detalle' }] });
  });
});

describe('the reach of a read', () => {
  it("is the run's repository and nothing else, whatever the agent sends", async () => {
    await read('pr.read', { number, repo: 'contoso/contoso' });

    expect(new Set(asked)).toEqual(new Set([REPO]));
  });

  it('is only of a run that has it, and none of them is an action of the chat', async () => {
    await expect(read('pr.diff', {}, { allowed: ['pr.read'] })).rejects.toBeInstanceOf(ActionNotAllowed);
    expect(RUN_READS.some(isChatAction)).toBe(false);
  });
});
