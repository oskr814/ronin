import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInstalled, placeOf, type Place } from './pins.js';
import { lockInstall } from './state.js';
import { isRemovable, noteUse, takenBytes, uninstall } from './uninstall.js';

// Uninstalling an agent's program (#1488).

let place: Place;

const put = (dir: string, version = place.pin.version) => {
  const bin = join(dir, version, place.pin.build.bin);
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, 'x'.repeat(1000));
};

beforeEach(() => {
  vi.stubEnv('RONIN_AGENTS_DIR', mkdtempSync(join(tmpdir(), 'ronin-uninstall-')));
  vi.stubEnv('CLAUDE_COMMAND', 'claude');
  place = placeOf('claude')!;
  put(place.dir);
});
afterEach(() => vi.unstubAllEnvs());

describe('uninstalling a program', () => {
  it('takes out its version and the one before, and frees what they took', async () => {
    put(place.dir, '1.0.0');
    const taken = await takenBytes(place);

    const end = await uninstall(place);

    expect([taken, end, isInstalled(place)]).toEqual([2000, 'uninstalled', false]);
    expect(readdirSync(place.dir)).toEqual([]);
  });

  it('waits for an install that is going on', async () => {
    const release = await lockInstall(place);

    expect([await uninstall(place), isInstalled(place)]).toEqual(['busy', true]);
    await release!();
    expect(await uninstall(place)).toBe('uninstalled');
  });

  it('waits for an agent that runs, and no longer once it ends', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
    noteUse('claude', child);

    const during = await uninstall(place);
    child.stdin.end();
    await once(child, 'close');

    expect([during, isInstalled(place)]).toEqual(['running', true]);
    expect(await uninstall(place)).toBe('uninstalled');
  });

  it("isn't held by an agent whose ronin died", async () => {
    const left = join(place.dir, '.using', 'abc');
    mkdirSync(dirname(left));
    writeFileSync(left, '');
    utimesSync(left, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

    expect(await uninstall(place)).toBe('uninstalled');
  });

  it("doesn't offer the one an image brings", () => {
    const bundled = mkdtempSync(join(tmpdir(), 'ronin-bundled-'));
    put(bundled);

    expect([isRemovable(place), isRemovable({ ...place, bundled })]).toEqual([true, false]);
  });

  it('notes nothing where ronin does not install it', () => {
    vi.stubEnv('RONIN_AGENTS_DIR', '');
    noteUse('claude', spawn(process.execPath, ['-e', '']));

    expect(existsSync(join(place.dir, '.using'))).toBe(false);
  });
});
