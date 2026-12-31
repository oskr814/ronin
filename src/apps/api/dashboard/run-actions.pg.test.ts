import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runsRoutes } from './runs.js';
import { RunRecord, type RunContext } from '@platform/agents/run-record.js';
import { askerOf } from '@platform/commands/run-link.js';
import { createCommand } from '@platform/commands/store.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { actionsOfRun, keepAction } from '@platform/actions/action-log.js';

const REPO = 'northwind/shoppingcart';
const CONTEXT: RunContext = {
  repo: REPO,
  taskType: 'fix-issue',
  label: 'issue #42',
  issueNumber: 42,
  workId: '9',
  askedBy: 'ana-dev',
  account: 'equipo',
  worktree: '/trabajo/42',
};

describe.skipIf(!TEST_DATABASE_URL)('what the agents did outside, kept', () => {
  const db = useTestDb(['agent_actions', 'runs', 'commands']);
  const before = process.env.RONIN_LOGS_DIR;
  let logs: string;

  beforeEach(() => {
    logs = mkdtempSync(join(tmpdir(), 'ronin-acciones-'));
    process.env.RONIN_LOGS_DIR = logs;
  });
  afterEach(() => {
    if (before === undefined) delete process.env.RONIN_LOGS_DIR;
    else process.env.RONIN_LOGS_DIR = before;
    rmSync(logs, { recursive: true, force: true });
  });

  const ranOnce = async () => {
    const record = RunRecord.start(CONTEXT);
    record.action({ name: 'issue.read', outcome: 'ok', reads: true, about: '#7' });
    record.action({ name: 'pr.create', outcome: 'ok', about: 'Cupones', url: 'https://github.com/northwind/shoppingcart/pull/43' });
    record.action({ name: 'git.push', outcome: 'refused', error: 'no hay nada que subir' });
    await record.end('ok');

    return record;
  };
  const get = (runId: string, repos: string[]) => runsRoutes().request(`/${runId}`, {}, { access: { repos: repos.map((repo) => ({ repo })) } } as never);

  it('says what changed something or was refused, who asked and for what, not what was read', async () => {
    const { runId } = await ranOnce();

    const rows = await db().selectFrom('agent_actions').selectAll().orderBy('name', 'desc').execute();

    expect(rows).toMatchObject([
      { run_id: runId, source: 'run', repo: REPO, issue_number: 42, work_id: '9', asked_by: 'ana-dev', name: 'pr.create', outcome: 'ok', about: 'Cupones' },
      { run_id: runId, asked_by: 'ana-dev', name: 'git.push', outcome: 'refused', error: 'no hay nada que subir' },
    ]);
    expect(await actionsOfRun(db(), runId)).toHaveLength(2);
  });

  it('is still there once the file of the run is gone, for who sees its repository', async () => {
    const { runId, path } = await ranOnce();
    rmSync(path);

    const seen = await get(runId, [REPO]);
    const hidden = await get(runId, ['contoso/contoso']);
    const unknown = await get('20260101T000000-fix-issue-1-abcd', [REPO]);

    expect(seen.status).toBe(200);
    expect(await seen.json()).toMatchObject({
      summary: { runId, state: 'ok' },
      lines: expect.arrayContaining([expect.objectContaining({ name: 'pr.create' }), { type: 'steps_gone' }]),
    });
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
  });

  it('never fails what was done when it cannot be kept', async () => {
    const broken = {
      insertInto: () => {
        throw new Error('sin base');
      },
    };

    await expect(keepAction({ repo: REPO, source: 'chat' }, { name: 'app.exec', outcome: 'ok' }, broken as never)).resolves.toBeUndefined();
  });

  it('is of whoever asked for the command the run answers', async () => {
    const { command } = await createCommand(db(), { repo: REPO, number: 42, kind: 'retry', requestedBy: 'luis-qa' });

    expect(await askerOf([command.id])).toBe('luis-qa');
    expect(await askerOf([])).toBeNull();
  });
});
