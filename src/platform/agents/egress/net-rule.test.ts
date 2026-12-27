import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const config = { agentNetRule: true, agentUidBase: 1500 };
vi.mock('@platform/config/config.js', () => ({ config }));
const exec = vi.fn();
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec }) }));
const { requireNetRule } = await import('./net-rule.js');
const { apartFrom, closedUids } = await import('../agent-user.js');

const user = { name: 'agent-1001', uid: 7501, gid: 11_501, home: '/home/agent-1001' };
beforeEach(() => {
  exec.mockReset();
  config.agentNetRule = true;
});

it.each(['EHOSTUNREACH EACCES', ''])('lets an agent start when nothing answers its user (%j)', async (stdout) => {
  exec.mockResolvedValue({ stdout });

  await requireNetRule(user);

  expect(exec.mock.calls[0]![2]).toMatchObject({ uid: 7501, gid: 11_501 });
});

it.each(['ECONNREFUSED', 'EHOSTUNREACH ECONNREFUSED', 'TIMEOUT', 'CONNECTED'])("doesn't when something does (%s)", async (stdout) => {
  exec.mockResolvedValue({ stdout });

  await expect(requireNetRule(user)).rejects.toThrow('agent-net');
});

it("doesn't look where the installation has no such service", async () => {
  config.agentNetRule = false;

  await requireNetRule(user);

  expect(exec).not.toHaveBeenCalled();
});

it('names in the script the users ronin gives those agents', () => {
  const script = readFileSync('scripts/agent-net.sh', 'utf8');
  const { first, last } = closedUids();
  const apart = [first, last].map((uid) => apartFrom({ ...user, uid }).gid);

  expect(script).toContain(`\nUIDS=${first}-${last}\n`);
  expect(script).toContain(`\nAPART=${apart.join('-')}\n`);
});
