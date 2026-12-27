import { expect, it, vi } from 'vitest';

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const { config } = await importOriginal<typeof import('@platform/config/config.js')>();

  return { config: { ...config, agentUidBase: 1500 } };
});
const { stepProcess } = await import('@domains/runtime/app/steps.js');

const user = (uid: number) => ({ name: 'agent', uid, gid: 11_501, home: '/home/agent' });

// The network holds the agents of a repo that blocks by their user: its app,
// which installs what it needs, goes in a group the rule lets out.
it("runs an app's step apart from the agents only where the network holds them", () => {
  const held = stepProcess({ as: user(7501) }, {});
  const free = stepProcess({ as: user(6501) }, {});

  expect(held).toMatchObject({ uid: 7501, gid: 27_501, groups: [11_501] });
  expect(free).toMatchObject({ uid: 6501, gid: 11_501 });
});
