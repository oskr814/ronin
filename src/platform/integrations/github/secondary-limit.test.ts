import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { log } from '@platform/logger.js';
import { expectIntegrationError } from '../contract-tests/common.js';
import { GithubClient } from './client.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';

// Once GitHub says its secondary limit, nobody with that token calls it until it's over.

let gh: RunningSimulator;
let now: number;
const VIEWER = 'query Viewer { viewer { login } }';

const clientFor = (token: string) => new GithubClient({ token, baseUrl: gh.url, now: () => new Date(now) });

beforeEach(async () => {
  gh = await startGithubSimulator();
  now = gh.sim.clock.now().getTime();
});

afterEach(async () => {
  await gh.stop();
});

describe('the secondary limit', () => {
  it('stops REST and GraphQL of every client with the token, and not the ones with another', async () => {
    const { token } = gh.sim.addUser('ana');
    const { token: other } = gh.sim.addUser('beto');
    gh.sim.failNext({ kind: 'secondary_rate_limit', retryAfter: 120 });
    await expectIntegrationError(clientFor(token).graphql(VIEWER), 'rate_limited');
    const sent = gh.sim.requests.length;

    const error = await expectIntegrationError(clientFor(token).rest('GET', '/user'), 'rate_limited');
    await expectIntegrationError(clientFor(token).graphql(VIEWER), 'rate_limited');

    expect(gh.sim.requests).toHaveLength(sent);
    expect(error.resetAt?.getTime()).toBe(now + 120_000);
    expect((await clientFor(other).rest('GET', '/user')).status).toBe(200);
  });

  it('calls again once it is over', async () => {
    const { token } = gh.sim.addUser('ana');
    gh.sim.failNext({ kind: 'secondary_rate_limit', retryAfter: 120 });
    await expectIntegrationError(clientFor(token).rest('GET', '/user'), 'rate_limited');

    now += 120_000;

    expect((await clientFor(token).rest('GET', '/user')).status).toBe(200);
  });

  it('without Retry-After waits twice as long each time in a row, and a minute again after an answer', async () => {
    const { token } = gh.sim.addUser('ana');
    const client = clientFor(token);
    const waitOfNextLimit = async () => {
      gh.sim.failNext({ kind: 'secondary_rate_limit' });
      const error = await expectIntegrationError(client.rest('GET', '/user'), 'rate_limited');
      const wait = error.resetAt!.getTime() - now;
      now += wait;

      return wait;
    };

    const inARow = [await waitOfNextLimit(), await waitOfNextLimit(), await waitOfNextLimit()];
    await client.rest('GET', '/user');

    expect(inARow).toEqual([60_000, 120_000, 240_000]);
    expect(await waitOfNextLimit()).toBe(60_000);
  });

  it('several calls refused at once are one hit', async () => {
    const { token } = gh.sim.addUser('ana');
    const client = clientFor(token);
    for (let i = 0; i < 3; i++) gh.sim.failNext({ kind: 'secondary_rate_limit' });

    const errors = await Promise.all([1, 2, 3].map(() => expectIntegrationError(client.rest('GET', '/user'), 'rate_limited')));

    expect(errors.map((e) => e.resetAt!.getTime() - now)).toEqual([60_000, 60_000, 60_000]);
  });

  it('says once in the log which call hit it and what was asked just before', async () => {
    const said = vi.spyOn(log, 'error').mockImplementation(() => {});
    const { token } = gh.sim.addUser('ana');
    const client = clientFor(token);
    await client.rest('GET', '/user');
    gh.sim.failNext({ kind: 'secondary_rate_limit' });

    await expectIntegrationError(client.graphql(VIEWER), 'rate_limited');
    await expectIntegrationError(client.graphql(VIEWER), 'rate_limited');

    expect(said).toHaveBeenCalledOnce();
    expect(said.mock.calls[0]![0]).toMatch(/límite secundario.*GitHub graphql Viewer: .*Último minuto: .*GET \/user ×1/);
    said.mockRestore();
  });
});
