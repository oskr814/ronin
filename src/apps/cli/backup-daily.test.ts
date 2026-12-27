import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The daily backup (scripts/backup.sh enable) and what it leaves said for the
// dashboard, against a docker, an age and a machine's services that only
// echo. Starting the service runs what its file says, as the machine would.
const SCRIPT = join(import.meta.dirname, '..', '..', '..', 'scripts', 'backup.sh');

const BINS = {
  docker: `#!/usr/bin/env bash
case "$*" in
  info) [ -z "$DENIED" ] || { echo 'permission denied' >&2; exit 1; } ;;
  "compose ps -q postgres") [ -n "$DOWN" ] || echo pg ;;
  *pg_dump*) [ -z "$BROKEN" ] || exit 1; printf BASE ;;
  *"-czf -"*) printf ARCHIVOS ;;
esac
`,
  age: '#!/usr/bin/env bash\nwhile [ $# -gt 0 ]; do [ "$1" != -o ] || out="$2"; shift; done\ncat > "$out"\n',
  uname: '#!/bin/sh\necho Linux\n',
  sleep: '#!/bin/sh\necho sleep >> "$OUT/calls"\n',
  loginctl: '#!/bin/sh\necho yes\n',
  systemctl: `#!/usr/bin/env bash
echo "$*" >> "$OUT/calls"
case "$*" in
  *"start ronin-backup-"*) unit="$(ls "$XDG_CONFIG_HOME"/systemd/user/*.service)"; eval "$(sed -n 's/^ExecStart=//p' "$unit")" ;;
esac
`,
};

let root: string;
const at = (...path: string[]) => join(root, ...path);
const units = () => (existsSync(at('config/systemd/user')) ? readdirSync(at('config/systemd/user')).sort() : []);
const report = () => JSON.parse(readFileSync(at('updates', 'backup.json'), 'utf8'));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-backup-daily-'));
  for (const dir of ['scripts', 'bin', 'out']) mkdirSync(at(dir));
  copyFileSync(SCRIPT, at('scripts', 'backup.sh'));
  for (const [name, text] of Object.entries(BINS)) {
    writeFileSync(at('bin', name), text);
    chmodSync(at('bin', name), 0o755);
  }
  writeFileSync(at('.env'), 'BACKUP_AGE_RECIPIENTS=age1prueba\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const done = spawnSync('bash', [at('scripts', 'backup.sh'), ...args], {
    env: { HOME: root, XDG_CONFIG_HOME: at('config'), PATH: `${at('bin')}:${process.env.PATH}`, OUT: at('out'), ...env },
    encoding: 'utf8',
  });

  return { code: done.status, out: done.stdout + done.stderr };
}

// As root the service is the system's, and its folder isn't the test's.
describe.skipIf(process.getuid?.() === 0)('a backup every day', () => {
  it('makes the first one through the service, and leaves its time for the dashboard', () => {
    const done = run(['enable', '04:30']);

    expect(done).toMatchObject({ code: 0, out: expect.stringContaining('cada día a las 04:30') });
    expect(units()).toEqual([expect.stringMatching(/\.service$/), expect.stringMatching(/\.timer$/)]);
    expect(readFileSync(at('config/systemd/user', units()[1]!), 'utf8')).toContain('OnCalendar=*-*-* 04:30:00\nPersistent=true');
    expect(readFileSync(at('updates', 'backup-daily'), 'utf8')).toBe('04:30\n');
    expect(report()).toMatchObject({ state: 'done', reason: '' });
    expect(readdirSync(at('backups'))).toHaveLength(1);
  });

  it('is not left on when the first one fails, and says why', () => {
    const done = run(['enable'], { BROKEN: '1' });

    expect(done.code).toBe(1);
    expect(done.out).toContain('se quitó');
    expect(units()).toEqual([]);
    expect(existsSync(at('updates', 'backup-daily'))).toBe(false);
    expect(report()).toMatchObject({ state: 'failed', reason: 'database', lastAt: '' });
  });

  it('says at once that the service cannot use Docker, without waiting for the machine to start', () => {
    const done = run(['enable'], { DENIED: '1', DOWN: '1' });

    expect(done.code).toBe(1);
    expect(done.out).toContain('no se puede usar Docker: permission denied');
    expect(report()).toMatchObject({ state: 'failed', reason: 'docker' });
    expect(readFileSync(at('out', 'calls'), 'utf8')).not.toContain('sleep');
  });

  it('is taken out, and the backups stay', () => {
    run(['enable']);

    const done = run(['disable']);

    expect(done.code).toBe(0);
    expect(units()).toEqual([]);
    expect(existsSync(at('updates', 'backup-daily'))).toBe(false);
    expect(readdirSync(at('backups'))).toHaveLength(1);
  });

  it.each([
    ['without a key', ['enable'], 'OTRA=1\n', 'BACKUP_AGE_RECIPIENTS'],
    ['with a time that is not one', ['enable', '25:00'], 'BACKUP_AGE_RECIPIENTS=age1x\n', 'la hora va como'],
  ])('is not turned on %s', (_, args, env, said) => {
    writeFileSync(at('.env'), env);

    const done = run(args);

    expect(done.code).not.toBe(0);
    expect(done.out).toContain(said);
    expect(units()).toEqual([]);
  });
});

describe('what a backup says', () => {
  it('keeps when the last good one was after one that fails, and leaves nothing half made', () => {
    run([]);
    const good = report();

    const failed = run([], { BROKEN: '1' });
    const down = run(['daily'], { DOWN: '1' });

    expect(failed.code).toBe(1);
    expect(down.code).toBe(1);
    expect(report()).toMatchObject({ state: 'failed', reason: 'database', lastAt: good.lastAt });
    expect(readFileSync(at('backup.log'), 'utf8')).toContain('Postgres no está corriendo');
    expect(readdirSync(at('backups'))).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\d$/)]);
  });
});
