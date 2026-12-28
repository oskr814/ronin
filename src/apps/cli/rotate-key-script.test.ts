import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/rotate-key.sh against a docker that writes down what it's asked,
// and fails at the step in $FAIL.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT"
case "$*" in
  *"ps -q --status running postgres"*) [ "$FAIL" = down ] || echo pg ;;
  *"rotate-key.js --check"*) [ "$FAIL" != check ] ;;
  *"rotate-key.js"*) [ "$FAIL" != reseal ] ;;
esac
`;
const OLD = 'a'.repeat(64);

let root: string;
const at = (...parts: string[]) => join(root, 'ronin', ...parts);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-rotate-'));
  mkdirSync(at('scripts'), { recursive: true });
  mkdirSync(join(root, 'bin'));
  for (const script of ['image.sh', 'rotate-key.sh']) copyFileSync(join(ROOT, 'scripts', script), at('scripts', script));
  writeFileSync(join(root, 'bin', 'docker'), FAKE_DOCKER, { mode: 0o755 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[] = ['--yes'], fail = '') {
  const out = join(root, 'docker');
  writeFileSync(out, '');
  const done = spawnSync('bash', [at('scripts', 'rotate-key.sh'), ...args], {
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OUT: out, FAIL: fail },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return { code: done.status, said: done.stdout + done.stderr, docker: readFileSync(out, 'utf8') };
}

const install = (text: string, file = '.env') => writeFileSync(at(file), text);
function keys(file = '.env') {
  const text = readFileSync(at(file), 'utf8');

  return { now: text.match(/^RONIN_CONNECTIONS_KEY=(.*)$/m)?.[1], next: text.match(/^RONIN_CONNECTIONS_KEY_NEXT=(.*)$/m)?.[1] };
}

describe('scripts/rotate-key.sh', () => {
  it('checks, stops, seals again and starts with the new key, which nobody sees', () => {
    install(`OTRA=1\nRONIN_CONNECTIONS_KEY=${OLD}\n`);

    const { code, said, docker } = run();

    const { now, next } = keys();
    expect(code).toBe(0);
    expect(now).toMatch(/^[0-9a-f]{64}$/);
    expect([now === OLD, next]).toEqual([false, undefined]);
    expect(docker).toMatch(/--check\n.*stop ronin runner\n.*rotate-key\.js\n.*up -d --no-deps ronin runner\n$/);
    expect(said + docker).not.toMatch(new RegExp(`${OLD}|${now}`));
    expect(readFileSync(at('.env'), 'utf8')).toContain('OTRA=1');
    expect(statSync(at('.env')).mode & 0o777).toBe(0o600);
  });

  it('without its database, or with a key that does not open it, stops nothing and leaves the .env as it was', () => {
    const before = `RONIN_CONNECTIONS_KEY=${OLD}\n`;
    install(before);

    const results = [run(['--yes'], 'down'), run(['--yes'], 'check'), run([])];

    expect(results.map((r) => [r.code, r.docker.includes('stop')])).toEqual([
      [1, false],
      [1, false],
      [1, false],
    ]);
    expect(readFileSync(at('.env'), 'utf8')).toBe(before);
  });

  it('failing halfway, starts with the key it had and keeps the new one to go on with the same', () => {
    install(`RONIN_CONNECTIONS_KEY=${OLD}\n`);

    const failed = run(['--yes'], 'reseal');
    const kept = keys();
    const again = run();

    expect([failed.code, failed.docker.trimEnd().endsWith('up -d --no-deps ronin runner')]).toEqual([1, true]);
    expect(kept.now).toBe(OLD);
    expect(again.code).toBe(0);
    expect(keys()).toEqual({ now: kept.next, next: undefined });
  });

  it('cut with the .env half changed, only finishes it', () => {
    const next = 'b'.repeat(64);
    install(`RONIN_CONNECTIONS_KEY=${next}\nRONIN_CONNECTIONS_KEY_NEXT=${next}\n`);

    const { code, docker } = run();

    expect(code).toBe(0);
    expect(keys()).toEqual({ now: next, next: undefined });
    expect(docker).not.toContain('rotate-key.js');
  });

  it('works on the personal one, whose ronin is one service, and asks which with both', () => {
    install(`RONIN_CONNECTIONS_KEY=${OLD}\n`, '.env.personal');
    const { docker } = run();
    install(`RONIN_CONNECTIONS_KEY=${OLD}\n`);

    const both = run();

    expect(docker).toContain('compose -f compose.local.yml --env-file .env.personal stop ronin\n');
    expect(both.said).toContain('--server');
    expect(keys().now).toBe(OLD);
  });
});
