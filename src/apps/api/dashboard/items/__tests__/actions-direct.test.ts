import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

// A preview asked from the tablero (#446): kept as a command and its worker
// launched with it, without a word on GitHub.
const launchPreviewWorker = vi.fn();
vi.mock('@apps/api/dashboard/chat/preview-data.js', () => ({ conversationOfPreview: async () => ({ conversation: 'c1' }) }));
vi.mock('@domains/previews/preview.js', () => ({ launchPreviewWorker: (...args: unknown[]) => launchPreviewWorker(...args) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent', previewsEnabled: true } }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
// The model's writes (#501, B2c): unblocking is the model's, the label its reflection.
const unblock = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/model/writes.js', () => ({ modelWrites: () => ({ unblock: (...args: unknown[]) => unblock(...args) }) }));
const launchConflictsWorker = vi.fn();
const setAutoMerge = vi.fn();
vi.mock('@domains/develop/conflicts.js', () => ({ launchConflictsWorker: (...args: unknown[]) => launchConflictsWorker(...args) }));
vi.mock('@domains/develop/auto-merge.js', () => ({ setAutoMerge: (...args: unknown[]) => setAutoMerge(...args) }));
const turnOnNative = vi.fn(async (..._args: unknown[]) => ({ reply: 'Auto-merge de GitHub activado.', refused: false }));
const turnOffNative = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/develop/native-auto-merge.js', () => ({
  turnOnNativeAutoMerge: (...args: unknown[]) => turnOnNative(...args),
  turnOffNativeAutoMerge: (...args: unknown[]) => turnOffNative(...args),
}));
const personIdentity = vi.fn(async (..._args: unknown[]) => ({ id: '7', login: 'ana-dev' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => ({}), personIdentity: (...args: unknown[]) => personIdentity(...args) }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
const clearInternalReviewFailure = vi.fn(async () => {});
vi.mock('@platform/state/local-state.js', () => ({ clearInternalReviewFailure: (...args: unknown[]) => clearInternalReviewFailure(...(args as [])) }));

const unblockStuckWrites = vi.fn(async (..._args: unknown[]) => 2);
vi.mock('@domains/model/stuck-writes.js', () => ({ unblockStuckWrites: (...args: unknown[]) => unblockStuckWrites(...args) }));

const { autoMergeDirect, autoMergesSettled } = await import('../actions.js');
const { listActions, runAction } = await import('./listed.js');
const { getCommand } = await import('@platform/commands/store.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const pr = {
  number: 849,
  title: '',
  url: '',
  author: 'ronin-agent',
  isDraft: false,
  headRefName: 'ronin/844/slice-1',
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
};
const gh = (previews: Array<{ prNumber: number; appName: string; url: string; sha: string }> = []) => ({
  repo: 'acme/product',
  fetchedAt: '',
  blocks: {},
  previews,
  openIssues: [],
  prIssue: {},
  issues: [],
  prs: [pr],
});
const REF = { kind: 'pr' as const, number: 849 };
const DETAIL = { fetchedAt: '', pr: { number: 849, title: '', body: '', author: '', createdAt: '', url: '', state: 'OPEN', comments: [] } };

describe.skipIf(!TEST_DATABASE_URL)('a preview asked straight to ronin', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  beforeEach(async () => {
    setDb(db);
    vi.clearAllMocks();
    launchPreviewWorker.mockReset();
    await db.deleteFrom('commands').execute();
  });

  it('is offered as asked to ronin, not as a comment', () => {
    const actions = listActions(REF, gh([{ prNumber: 849, appName: 'webapp', url: '', sha: 'abc' }]), DETAIL, 'ana-dev');
    expect(actions.filter((a) => a.direct).map((a) => a.id)).toEqual([
      'resolve-conflicts',
      'preview-data',
      'preview-reseed',
      'preview',
      'preview-stop',
      'auto-merge-on',
    ]);
  });

  it('keeps the command and launches its worker with it, writing nothing on GitHub; asked again, gives the first', async () => {
    const post = vi.fn();
    const first = await runAction(
      ENTRY,
      REF,
      gh(),
      DETAIL,
      { login: 'ana-dev', token: 't' },
      'preview',
      'un cliente con 10 pedidos',
      post,
      ['webapp', 'backoffice'],
      'webapp',
    );
    expect(post).not.toHaveBeenCalled();
    expect(first).toMatchObject({
      existing: false,
      command: {
        repo: 'acme/product',
        number: 849,
        kind: 'preview',
        requestedBy: 'ana-dev',
        status: 'queued',
        args: { app: 'webapp', text: 'un cliente con 10 pedidos' },
      },
    });
    expect(launchPreviewWorker).toHaveBeenCalledWith({
      repo: 'acme/product',
      prNumber: 849,
      action: 'up',
      args: 'webapp\n\nun cliente con 10 pedidos',
      command: first.command!.id,
      conversation: 'c1',
      by: 'ana-dev',
    });
    const again = await runAction(ENTRY, REF, gh(), DETAIL, { login: 'beto-dev', token: 't' }, 'preview', '', post, ['webapp', 'backoffice'], 'backoffice');
    expect(again).toMatchObject({ existing: true, command: { id: first.command!.id, requestedBy: 'ana-dev' } });
    expect(launchPreviewWorker).toHaveBeenCalledTimes(1);
  });

  // #1073: a preview up keeps its data unless someone asks for it from scratch.
  describe('with the preview up', () => {
    const UP = { prNumber: 849, appName: 'webapp', chosen: ['webapp'], url: '', sha: 'abc' };
    const ana = { login: 'ana-dev', token: 't' };
    const ask = (id: string, text: string, opts: { app?: string; fresh?: boolean; held?: boolean } = {}) => {
      const up = { ...UP, ...(opts.held ? { held: { sha: 'def', reason: 'cambió el compose' } } : {}) };
      const none = undefined;

      return runAction(ENTRY, REF, gh([up]), DETAIL, ana, id, text, vi.fn(), ['webapp', 'backoffice'], opts.app, none, none, none, none, opts.fresh);
    };

    it('adjusts its data with what is asked, each request on its own', async () => {
      // Act
      const first = await ask('preview-data', 'un pedido vencido');
      const second = await ask('preview-data', 'borra al cliente demo');

      // Assert
      expect(first.command).toMatchObject({ kind: 'preview-data', args: { text: 'un pedido vencido' } });
      expect(second.existing).toBe(false);
      expect(launchPreviewWorker.mock.calls.map(([request]) => request)).toEqual([
        { repo: 'acme/product', prNumber: 849, action: 'data', text: 'un pedido vencido', command: first.command!.id, conversation: 'c1' },
        { repo: 'acme/product', prNumber: 849, action: 'data', text: 'borra al cliente demo', command: second.command!.id, conversation: 'c1' },
      ]);
    });

    it('loads its base data again, once at a time (#1586)', async () => {
      // Act
      const first = await ask('preview-reseed', '');
      const second = await ask('preview-reseed', '');

      // Assert
      expect(first.command).toMatchObject({ kind: 'preview-reseed', status: 'queued' });
      expect(second).toMatchObject({ existing: true, command: { id: first.command!.id } });
      expect(launchPreviewWorker.mock.calls.map(([request]) => request)).toEqual([
        { repo: 'acme/product', prNumber: 849, action: 'reseed', command: first.command!.id },
      ]);
    });

    it('adjusts them too when the preview is asked again with words', async () => {
      const { command } = await ask('preview', 'un pedido vencido', { app: 'webapp' });

      expect(command).toMatchObject({ kind: 'preview-data' });
      expect(launchPreviewWorker).toHaveBeenCalledWith(expect.objectContaining({ action: 'data', text: 'un pedido vencido' }));
    });

    it('says it is up when asked again without words', async () => {
      await expect(ask('preview', '', { app: 'webapp' })).rejects.toThrow('La preview ya está arriba en el último commit');
      expect(launchPreviewWorker).not.toHaveBeenCalled();
    });

    it.each([
      ['asked from scratch', { app: 'webapp', fresh: true }, 'con 40 pedidos'],
      ['asked for another app', { app: 'backoffice' }, ''],
      ['it could not follow the last commit', { app: 'webapp', held: true }, ''],
    ])('brings it up from scratch when %s', async (_why, opts, text) => {
      const { command } = await ask('preview', text, opts);

      expect(command).toMatchObject({ kind: 'preview' });
      expect(launchPreviewWorker).toHaveBeenCalledWith(expect.objectContaining({ action: 'up', fresh: true }));
    });
  });

  // #1586: the ones picked in the dialog.
  describe('with several apps', () => {
    const none = undefined;
    const ask = (names: string[], previews: object[] = []) =>
      runAction(
        ENTRY,
        REF,
        gh(previews as never),
        DETAIL,
        { login: 'ana-dev', token: 't' },
        'preview',
        '',
        vi.fn(),
        ['webapp', 'panel', 'api'],
        none,
        none,
        none,
        none,
        none,
        none,
        names,
      );

    it('sends the names together, and keeps them to ask again', async () => {
      const { command } = await ask(['panel', 'webapp']);

      expect(command).toMatchObject({ kind: 'preview', args: { app: 'webapp, panel', apps: ['webapp', 'panel'] } });
      expect(launchPreviewWorker).toHaveBeenCalledWith(expect.objectContaining({ args: 'webapp, panel' }));
    });

    it('resumes a paused one asked with the apps it has, and says no to one that is not there', async () => {
      const paused = { prNumber: 849, appName: 'webapp', chosen: ['webapp'], url: '', sha: 'abc', paused: { at: '2026-12-07T10:00:00Z', by: 'ttl' } };

      const { command } = await ask(['webapp'], [paused]);

      expect(command!.args).not.toHaveProperty('app');
      await expect(ask(['otra'])).rejects.toThrow('No hay una aplicación «otra»');
    });
  });

  it('takes a preview down the same way', async () => {
    const done = await runAction(
      ENTRY,
      REF,
      gh([{ prNumber: 849, appName: 'webapp', url: '', sha: 'abc' }]),
      DETAIL,
      { login: 'ana-dev', token: 't' },
      'preview-stop',
      undefined,
      vi.fn(),
    );
    expect(launchPreviewWorker).toHaveBeenCalledWith({ repo: 'acme/product', prNumber: 849, action: 'stop', command: done.command!.id });
  });

  // Phase 4 (#446): the rest of the actions, straight to ronin too.
  const SESSION = { login: 'ana-dev', token: 't' };
  const UNMANAGED = { ...gh(), openIssues: [{ number: 901, title: '', url: '' }] };
  const BLOCKED = {
    ...gh(),
    issues: [{ number: 844, title: '', url: '', status: 'blocked' as const, id: 'acme/product#844', key: 'acme/product#844', slices: [] }],
  };

  it('resolves conflicts in its worker, and turns auto-merge on here, answering in the command and waking its sweep', async () => {
    const conflicts = await runAction(ENTRY, REF, gh(), DETAIL, SESSION, 'resolve-conflicts', undefined, vi.fn());
    expect(launchConflictsWorker).toHaveBeenCalledWith({ repo: 'acme/product', prNumber: 849, command: conflicts.command!.id });
    setAutoMerge.mockResolvedValueOnce({ reply: '🔀 Auto-merge activado.', refused: false });
    const wake = vi.fn(async () => {});

    const on = await runAction(ENTRY, REF, gh(), DETAIL, SESSION, 'auto-merge-on', undefined, vi.fn(), [], undefined, undefined, wake);
    await autoMergesSettled();

    expect(setAutoMerge).toHaveBeenCalledWith(849, 'on', SESSION.login);
    // No label wakes it anymore (#970): turning it on does.
    expect(wake).toHaveBeenCalledWith('acme/product', ['pr-849'], ['auto-merge']);
    expect(await getCommand(db, on.command!.id)).toMatchObject({
      kind: 'auto-merge-on',
      status: 'done',
      messages: [expect.objectContaining({ text: '🔀 Auto-merge activado.' })],
    });
  });

  it("turns on the host's own as the person, without ronin's; off turns off both (#1667)", async () => {
    setAutoMerge.mockClear();
    setAutoMerge.mockResolvedValueOnce({ reply: 'Auto-merge desactivado.', refused: false });

    const on = await autoMergeDirect(ENTRY, 27, 'ana-dev', true, undefined, true);
    await autoMergesSettled();
    const asked = setAutoMerge.mock.calls.length;
    await autoMergeDirect(ENTRY, 27, 'ana-dev', false);
    await autoMergesSettled();

    expect(turnOnNative).toHaveBeenCalledWith(27, { id: '7', login: 'ana-dev' });
    expect(asked).toBe(0);
    expect(await getCommand(db, on.id)).toMatchObject({ status: 'done', messages: [expect.objectContaining({ text: 'Auto-merge de GitHub activado.' })] });
    expect(turnOffNative).toHaveBeenCalledWith(27);
    expect(setAutoMerge).toHaveBeenCalledWith(27, 'off', 'ana-dev');
  });

  it('asks to connect the account before keeping anything', async () => {
    personIdentity.mockRejectedValueOnce(new Error('sin cuenta'));
    turnOnNative.mockClear();

    await expect(autoMergeDirect(ENTRY, 27, 'ana-dev', true, undefined, true)).rejects.toThrow('sin cuenta');

    expect(turnOnNative).not.toHaveBeenCalled();
  });

  // #504: reading the open PRs doesn't hold the answer.
  it('answers with the auto-merge running, and ends it after, also when GitHub fails', async () => {
    let release = () => {};
    setAutoMerge.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ reply: '🔀 Auto-merge activado.', refused: false });
        }),
    );
    setAutoMerge.mockRejectedValueOnce(new Error('GitHub no contestó'));

    const on = await runAction(ENTRY, REF, gh(), DETAIL, SESSION, 'auto-merge-on', undefined, vi.fn());
    const running = await getCommand(db, on.command!.id);
    release();
    const failed = await runAction(ENTRY, REF, gh(), DETAIL, SESSION, 'auto-merge-on', undefined, vi.fn());
    await autoMergesSettled();

    expect(on.command).toMatchObject({ kind: 'auto-merge-on', status: 'running' });
    expect(running?.status).toBe('running');
    expect((await getCommand(db, on.command!.id))?.status).toBe('done');
    expect(await getCommand(db, failed.command!.id)).toMatchObject({ status: 'failed', error: 'GitHub no contestó' });
  });

  it('asks for the internal review again: due again on its head, and the issue woken (#491)', async () => {
    const wake = vi.fn(async () => {});

    const asked = await runAction(
      ENTRY,
      { kind: 'pr', number: 849, issue: 844 },
      gh(),
      { ...DETAIL, internalReviewFailed: true },
      SESSION,
      'internal-review',
      undefined,
      vi.fn(),
      [],
      undefined,
      undefined,
      wake,
    );

    expect(clearInternalReviewFailure).toHaveBeenCalledWith(849);
    expect(asked.command).toMatchObject({ kind: 'internal-review', status: 'done' });
    expect(wake).toHaveBeenLastCalledWith('acme/product', ['issue-844', 'pr-849'], ['issues']);
  });

  it('unblocks an issue with the answer kept for the agent, and asks for a spike waking the issue commands', async () => {
    const wake = vi.fn(async () => {});
    const post = vi.fn();
    const ISSUE = { kind: 'issue' as const, number: 844 };
    const unblocked = await runAction(ENTRY, ISSUE, BLOCKED, undefined, SESSION, 'unblock', 'Usá la tabla de clientes', post, [], undefined, undefined, wake);
    expect(post).not.toHaveBeenCalled();
    expect(unblock).toHaveBeenCalledWith(844, 'ana-dev');
    expect(unblocked.command).toMatchObject({ kind: 'unblock', status: 'done', args: { text: 'Usá la tabla de clientes' } });
    expect(wake).toHaveBeenLastCalledWith('acme/product', ['issue-844'], ['issues']);
    const spike = await runAction(
      ENTRY,
      { kind: 'issue', number: 901 },
      UNMANAGED,
      undefined,
      SESSION,
      'spike',
      'cómo se calcula el total',
      post,
      ['webapp', 'backoffice'],
      'webapp',
      undefined,
      wake,
    );
    expect(spike.command).toMatchObject({ kind: 'spike', status: 'queued', args: { app: 'webapp', text: 'cómo se calcula el total' } });
    expect(wake).toHaveBeenLastCalledWith('acme/product', ['issue-901'], ['issue-commands']);
    expect(post).not.toHaveBeenCalled();
  });

  it("offers sending again or discarding an issue's writes that didn't go out, straight to ronin", () => {
    const stuck = {
      stuckWrites: [
        { number: 844, expired: false, writes: [{ operation: 'issues.reflectState', what: 'el estado del issue', error: 'forbidden: sin permiso' }] },
      ],
    };

    const actions = listActions({ kind: 'issue', number: 844, pr: 849 }, gh(), { ...DETAIL, ...stuck }, 'ana-dev');

    expect(actions.filter((a) => a.id.endsWith('-writes')).map((a) => [a.id, a.label, a.direct, a.target])).toEqual([
      ['retry-writes', 'Reintentar la escritura a GitHub', true, 844],
      ['discard-writes', 'Descartar la escritura a GitHub', true, 844],
    ]);
  });

  it("sends an issue's and its PR's stuck writes again as the person, kept as a command, waking the issue", async () => {
    const wake = vi.fn(async () => {});
    const stuck = { stuckWrites: [{ number: 849, expired: true, writes: [{ operation: 'code.comment', what: 'un comentario en el PR', error: null }] }] };

    const asked = await runAction(
      ENTRY,
      { kind: 'issue', number: 844, pr: 849 },
      gh(),
      { ...DETAIL, ...stuck },
      SESSION,
      'retry-writes',
      undefined,
      vi.fn(),
      [],
      undefined,
      undefined,
      wake,
    );

    expect(unblockStuckWrites).toHaveBeenCalledWith(expect.anything(), 'acme/product', { numbers: [844, 849] }, 'retry', SESSION.login);
    expect(asked.command).toMatchObject({ kind: 'retry-writes', status: 'done', requestedBy: SESSION.login });
    expect(wake).toHaveBeenLastCalledWith('acme/product', ['issue-844'], ['issues']);
  });

  it('asks for a prototype straight to ronin, read by the issue commands as a /prototype', async () => {
    const wake = vi.fn(async () => {});
    const post = vi.fn();

    const asked = await runAction(
      ENTRY,
      { kind: 'issue', number: 901 },
      UNMANAGED,
      undefined,
      SESSION,
      'prototype',
      'el modal más ancho',
      post,
      ['webapp', 'backoffice'],
      'backoffice',
      undefined,
      wake,
    );

    expect(asked.command).toMatchObject({ kind: 'prototype', status: 'queued', args: { app: 'backoffice', text: 'el modal más ancho' } });
    expect(wake).toHaveBeenLastCalledWith('acme/product', ['issue-901'], ['issue-commands']);
    expect(post).not.toHaveBeenCalled();
  });
});
