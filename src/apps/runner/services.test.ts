import { readFileSync } from 'node:fs';
import { createServer, connect, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { host } from '@platform/host/host.js';
import { forward, tidyDocker } from './services.js';

// Another loopback address stands in for the Docker container: macOS only has 127.0.0.1 and ::1.
const ELSEWHERE = process.platform === 'linux' ? '127.0.0.2' : '::1';

const open: Server[] = [];
afterEach(() => {
  open.splice(0).forEach((server) => server.close());
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("brings a port of the runner's Docker to localhost", async () => {
  const there = createServer((socket) => socket.end('hola'));
  const port = await host().freePort();
  await new Promise<void>((resolve) => there.listen(port, ELSEWHERE, resolve));
  open.push(there, await forward(port, ELSEWHERE));

  const said = await new Promise<string>((resolve, reject) => {
    let text = '';
    connect(port, '127.0.0.1')
      .on('data', (data) => (text += data))
      .on('end', () => resolve(text))
      .on('error', reject);
  });

  expect((there.address() as AddressInfo).address).toBe(ELSEWHERE);
  expect(said).toBe('hola');
});

describe('tidyDocker', () => {
  const OWN = 'unix:///run/ronin-docker/docker.sock';
  const spy = () => vi.spyOn(host(), 'exec').mockResolvedValue({ stdout: 'abc\n', stderr: '' } as never);

  it("never touches a Docker that isn't the runner's own", async () => {
    const exec = spy();

    for (const other of ['', 'unix:///var/run/docker.sock', 'unix:///home/ana/.colima/default/docker.sock', 'tcp://localhost:2376']) {
      vi.stubEnv('DOCKER_HOST', other);
      await tidyDocker();
    }

    expect(exec).not.toHaveBeenCalled();
  });

  it("clears what was left in the runner's own", async () => {
    const exec = spy();
    vi.stubEnv('DOCKER_HOST', OWN);

    await tidyDocker();

    expect(exec.mock.calls.map(([, args]) => args.slice(0, 2).join(' '))).toEqual(['ps -aq', 'rm -f', 'system prune', 'volume prune']);
  });

  it('knows its own by the socket of compose.runner.yml', () => {
    const compose = readFileSync('compose.runner.yml', 'utf8');

    expect(compose).toContain(`DOCKER_HOST: ${OWN}\n`);
  });
});
