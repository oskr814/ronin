import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// `scripts/local.sh tailnet`: the dashboard of personal mode on the tailnet,
// against a tailscale that keeps what it's told to serve in a file, and a
// docker that only echoes.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const HOST = 'mac.ejemplo.ts.net';

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$OUT/calls"
case "$*" in
  *"logs --no-log-prefix"*) echo 'http://ronin.localhost:3940/api/auth/local?code=abc' ;;
esac
`;
const FAKE_TAILSCALE = `#!/usr/bin/env bash
echo "tailscale $*" >> "$OUT/calls"
case "$*" in
  "status --json"*) printf '{\\n  "BackendState": "%s",\\n  "Self": {\\n    "DNSName": "${HOST}."\\n  }\\n}\\n' "\${STATE:-Running}" ;;
  "serve status --json") cat "$OUT/served" ;;
  "serve --bg --https="*)
    [ -z "$NO_SERVE" ] || exit 1
    port="\${3#--https=}"
    printf '{\\n "TCP": {\\n  "%s": {\\n   "HTTPS": true\\n  }\\n },\\n "Web": {\\n  "${HOST}:%s": {\\n   "Handlers": {\\n    "/": {\\n     "Proxy": "%s"\\n    }\\n   }\\n  }\\n }\\n}\\n' "$port" "$port" "$4" > "$OUT/served" ;;
  "serve --https="*" off") echo '{}' > "$OUT/served" ;;
esac
`;

let root: string;
const at = (...path: string[]) => join(root, ...path);
const env = () => readFileSync(at('.env.personal'), 'utf8');
const serving = (port: number, target: string, more = {}) =>
  writeFileSync(
    at('out', 'served'),
    JSON.stringify({ TCP: { [port]: { HTTPS: true } }, Web: { [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: target } } } }, ...more }),
  );

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-tailnet-'));
  for (const dir of ['scripts', 'bin', 'out']) mkdirSync(at(dir));
  for (const script of ['image.sh', 'tailnet.sh', 'local.sh']) copyFileSync(join(ROOT, 'scripts', script), at('scripts', script));
  const bins = { docker: FAKE_DOCKER, tailscale: FAKE_TAILSCALE, curl: '#!/usr/bin/env bash\nexit 6\n', gh: '#!/usr/bin/env bash\necho persona\n' };
  for (const [name, text] of Object.entries(bins)) {
    writeFileSync(at('bin', name), text);
    chmodSync(at('bin', name), 0o755);
  }
  writeFileSync(at('Dockerfile'), '');
  writeFileSync(at('.env.personal'), 'RONIN_PG_PASSWORD=inventada\n');
  writeFileSync(at('out', 'served'), '{}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], extra: Record<string, string> = {}) {
  writeFileSync(at('out', 'calls'), '');
  const done = spawnSync('bash', [at('scripts', 'local.sh'), ...args], {
    env: { HOME: root, PATH: `${at('bin')}:${process.env.PATH}`, OUT: at('out'), ...extra },
    encoding: 'utf8',
  });

  return { code: done.status, out: done.stdout + done.stderr, calls: readFileSync(at('out', 'calls'), 'utf8') };
}

describe('the dashboard of personal mode on the tailnet', () => {
  it('is published over https, written down, and its link printed next to the local one', () => {
    const done = run(['tailnet']);

    expect(done.code).toBe(0);
    expect(done.calls).toContain('tailscale serve --bg --https=8443 http://127.0.0.1:3940\n');
    expect(env()).toContain(`RONIN_TAILNET_URL=https://${HOST}:8443\n`);
    expect(done.calls).toMatch(/docker compose .* up -d/);
    expect(done.out).toContain('http://ronin.localhost:3940/api/auth/local?code=abc');
    expect(done.out).toContain(`https://${HOST}:8443/api/auth/local?code=abc`);
  });

  it('goes to the port ronin has, and leaves the one from before when it is given another', () => {
    writeFileSync(at('.env.personal'), 'RONIN_PG_PASSWORD=inventada\nRONIN_PORT=3950\n');
    run(['tailnet']);

    const done = run(['tailnet', '9443']);

    expect(done.calls).toContain('tailscale serve --bg --https=9443 http://127.0.0.1:3950\n');
    expect(env()).toContain(`RONIN_TAILNET_URL=https://${HOST}:9443\n`);
  });

  it('is taken out with --quitar', () => {
    run(['tailnet']);

    const done = run(['tailnet', '--quitar']);

    expect(done.code).toBe(0);
    expect(done.calls).toContain('tailscale serve --https=8443 off');
    expect(env()).not.toContain('RONIN_TAILNET_URL');
    expect(done.out).not.toContain(HOST);
  });

  it('follows ronin to another local port, once asked again', () => {
    run(['tailnet']);

    const moved = run([], { RONIN_PORT: '3950' });
    const again = run(['tailnet']);

    expect(moved.out).toContain('Tailscale ya no publica el tablero');
    expect(again.calls).toContain('tailscale serve --bg --https=8443 http://127.0.0.1:3950\n');
  });

  it.each([
    ['something else is on that port', () => serving(8443, 'http://127.0.0.1:5000'), {}, 'ya publica otra cosa'],
    ['that port is open to the Internet', () => serving(8443, 'http://127.0.0.1:3940', { AllowFunnel: { [`${HOST}:8443`]: true } }), {}, 'abierto a Internet'],
    ['the machine is not connected', () => {}, { STATE: 'Stopped' }, 'no está conectada'],
    ['Tailscale refuses', () => {}, { NO_SERVE: '1' }, 'No se cambió nada'],
    ['ronin was never started', () => writeFileSync(at('.env.personal'), ''), {}, 'primero hace falta levantarlo'],
  ])('changes nothing when %s', (_, prepare, extra, said) => {
    prepare();
    const before = readFileSync(at('out', 'served'), 'utf8');

    const done = run(['tailnet'], extra);

    expect(done.code).not.toBe(0);
    expect(done.out).toContain(said);
    expect(done.calls).not.toContain('docker');
    expect(readFileSync(at('out', 'served'), 'utf8')).toBe(before);
    expect(env()).not.toContain('RONIN_TAILNET_URL');
  });

  it('touches no tailscale without being asked', () => {
    const done = run([]);

    expect(done.code).toBe(0);
    expect(done.calls).not.toContain('tailscale');
  });
});
