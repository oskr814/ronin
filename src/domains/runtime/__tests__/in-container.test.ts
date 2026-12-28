import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inContainer } from '../compose-services.js';

// With the real commands on real files, and a `docker` that runs here what it
// would in the container.
let root: string;
let checkout: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-in-container-'));
  checkout = join(root, 'checkout');
  mkdirSync(join(checkout, 'dist'), { recursive: true });
  writeFileSync(join(checkout, 'main.ts'), 'igual');
  writeFileSync(join(checkout, 'dist', 'main.js'), 'igual');

  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin', 'docker'), '#!/bin/sh\nexec "$@"\n');
  chmodSync(join(root, 'bin', 'docker'), 0o755);
  vi.stubEnv('PATH', `${join(root, 'bin')}${delimiter}${process.env.PATH}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const changed = (...paths: string[]) => paths.map((path) => statSync(join(checkout, path), { bigint: true }).ctimeNs);

describe('inContainer', () => {
  it("doesn't touch the metadata of the files the command didn't write (#1583)", async () => {
    // Arrange
    const { uid, gid } = statSync(join(checkout, 'main.ts'));
    const owner = { name: 'agent-1', uid, gid, home: root };
    const before = changed('.', 'main.ts', 'dist', 'dist/main.js');
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Act
    const nothing = await inContainer([], 'true', { cwd: checkout, checkoutDir: checkout, owner });
    const same = changed('.', 'main.ts', 'dist', 'dist/main.js');
    const writing = await inContainer([], 'echo otro > dist/main.js', { cwd: checkout, checkoutDir: checkout, owner });
    const after = changed('.', 'main.ts', 'dist', 'dist/main.js');

    // Assert
    expect([nothing.exitCode, writing.exitCode]).toEqual([0, 0]);
    expect(same).toEqual(before);
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(readFileSync(join(checkout, 'dist', 'main.js'), 'utf8')).toBe('otro\n');
  });
});
