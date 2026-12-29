import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo } from './repo-context.js';
import { storedManifestLine } from './stored-manifest.js';

const TEXT = '{"apps": [{"run": "pnpm dev", "url": "http://localhost:3000"}]}';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-stored-manifest-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const run = (stored: boolean) =>
  withActiveRepo(
    { productRepo: 'northwind/shoppingcart', productRepoPath: dir, ...(stored ? { appManifest: { text: TEXT, by: 'jefa', at: '2026-12-09T00:00:00Z' } } : {}) },
    () => storedManifestLine(dir),
  );

describe('storedManifestLine', () => {
  it('hands the run the manifest ronin keeps (#925)', async () => {
    const line = await run(true);

    expect(line).toContain('never add it to the repo');
    expect(line).toContain(TEXT);
  });

  it('says nothing when ronin keeps none', async () => {
    const line = await run(false);

    expect(line).toBe('');
  });

  it("says nothing when the checkout has its own, which wins over ronin's (#1586)", async () => {
    // Arrange
    await writeFile(join(dir, 'ronin.app.json'), TEXT);

    // Act
    const line = await run(true);

    // Assert
    expect(line).toBe('');
  });

  it("still hands it when the checkout's is of the format before, which doesn't count", async () => {
    // Arrange
    await writeFile(join(dir, 'ronin.app.json'), '{"apps": {"web": {"path": "web", "steps": []}}}');

    // Act
    const line = await run(true);

    // Assert
    expect(line).toContain(TEXT);
    expect(line).toContain('is not what ronin uses');
  });
});
