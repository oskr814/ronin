import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { LiveCodex } = await import('@platform/integrations/codex/live.js');
const { codexRpcIn, installFakeCodex, scriptCodex } = await import('@platform/integrations/codex/simulator/fake-codex.js');
const { commitAsked, startTurn } = await import('../commit.js');

describe.skipIf(!TEST_DATABASE_URL)('a change Codex makes with a command (#1561)', () => {
  useTestDb(['quotas']);

  it('is in the commit, once it says the file is its change', async () => {
    // Arrange
    process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'strays-codex-logs-'));
    const codexHome = mkdtempSync(join(tmpdir(), 'strays-codex-account-'));
    writeFileSync(join(codexHome, 'auth.json'), '{}');
    const dir = mkdtempSync(join(tmpdir(), 'strays-codex-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '--quiet', '-b', 'main');
    git('config', 'user.name', 'ronin');
    git('config', 'user.email', 'ronin@example.test');
    writeFileSync(join(dir, '.gitignore'), '.fake-codex*\n');
    writeFileSync(join(dir, 'title.ts'), 'antes\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'base');
    const said = (text: string) => ({ method: 'item/completed', params: { item: { id: 'm1', type: 'agentMessage', text } } });
    const node = { id: 'c1', type: 'commandExecution', command: `node -e "fs.writeFileSync('title.ts', …)"`, commandActions: [] };
    scriptCodex(dir, {
      turns: [
        {
          writes: { 'title.ts': 'después\n' },
          notifications: [
            { method: 'item/started', params: { item: node } },
            { method: 'item/completed', params: { item: { ...node, status: 'completed', exitCode: 0 } } },
            said('Listo.'),
          ],
        },
        { notifications: [said('Incluir: title.ts')] },
      ],
    });
    const agent = new LiveCodex({
      command: installFakeCodex(),
      account: 'equipo',
      codexHome,
      cwd: dir,
      user: null,
      pluginDir: '/nope',
      label: 'prueba',
      access: 'edit',
    });
    const checkout = { dir, repo: dir, user: null };

    // Act
    await agent.start();
    const turn = await startTurn(checkout);
    const ask = (text: string) =>
      agent.ask(
        text,
        () => {},
        (path) => turn.edited.add(path),
      );
    await ask('Cambia el título');
    const told = [...turn.edited];
    const { made, note } = await commitAsked(checkout, { turn, subject: 'Título nuevo', body: '', branch: 'feature', label: 'prueba', ask });
    await agent.stop();

    // Assert
    expect(told).toEqual([]);
    expect(made?.files).toEqual(['title.ts']);
    expect(git('show', 'HEAD:title.ts')).toBe('después');
    expect(note).toBeNull();
    const turns = codexRpcIn(dir).filter((m) => m.method === 'turn/start');
    expect(JSON.stringify(turns[1]?.params)).toContain('- title.ts');
  });
});
