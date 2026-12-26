import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentIntegration, LiveAgentOptions } from '../integrations/contract/agent.js';

// A conversation's agent goes as the user of its checkout, never as ronin's own.

const config = vi.hoisted(() => ({ agentUidBase: 1500 as number | null, agentsShareUser: false }));
vi.mock('../config/config.js', () => ({ config }));

const { liveAgent } = await import('./repo-agent.js');

const live = vi.fn(() => ({}) as ReturnType<AgentIntegration['live']>);
const agent = { live } as unknown as AgentIntegration;
const opts = (user: LiveAgentOptions['user']) => ({ cwd: '/x', user, label: 'chat' }) as LiveAgentOptions;

describe('liveAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.agentUidBase = 1500;
    config.agentsShareUser = false;
  });

  it('starts as the user it is given', () => {
    liveAgent(opts({ name: 'agent-1', uid: 6501, gid: 11500, home: '/home/agent-1' }), agent);

    expect(live).toHaveBeenCalledOnce();
  });

  it('starts none without a user, whether the machine has them or not', () => {
    expect(() => liveAgent(opts(null), agent)).toThrow('no recibió un usuario propio');

    config.agentUidBase = null;
    expect(() => liveAgent(opts(null), agent)).toThrow('RONIN_AGENT_UID_BASE');
    expect(live).not.toHaveBeenCalled();
  });
});
