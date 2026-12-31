import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// What ronin is built, tested and run with is fixed: an image by its digest,
// an action by its commit. A tag can be moved to something else.
// .github/dependabot.yml proposes the new ones.
const ROOT = join(import.meta.dirname, '..', '..');
const WORKFLOWS = join('.github', 'workflows');

const DIGEST = /@sha256:[0-9a-f]{64}$/;
// ronin's own: built here, or its version, whose signature is checked.
const OWN = /^(ronin:|\$\{RONIN_VERSION)/;

function found(files: string[], pattern: RegExp) {
  return files.flatMap((file) => [...readFileSync(join(ROOT, file), 'utf8').matchAll(pattern)].map((match) => ({ file, value: match[1]!.trim() })));
}

const composes = readdirSync(ROOT).filter((file) => /^compose.*\.yml$/.test(file));
const workflows = readdirSync(join(ROOT, WORKFLOWS)).map((file) => join(WORKFLOWS, file));

const composeImages = found(composes, /^\s*image:\s*(\S+)/gm);

describe('what ronin is built and run with', () => {
  it("each compose file's image goes by its digest", () => {
    const others = composeImages.filter(({ value }) => !OWN.test(value));

    expect(others.length).toBeGreaterThan(0);
    expect(others.filter(({ value }) => !DIGEST.test(value))).toEqual([]);
  });

  it("the Dockerfile's images go by their digest", () => {
    const stages = found(['Dockerfile'], /^FROM \S+ AS (\S+)/gm).map(({ value }) => value);
    const images = found(['Dockerfile'], /^(?:FROM|# syntax=)\s*(\S+)/gm).filter(({ value }) => !stages.includes(value));

    expect(images.length).toBeGreaterThan(1);
    expect(images.filter(({ value }) => !DIGEST.test(value))).toEqual([]);
  });

  it("each workflow's action goes by its commit, with its version next to it", () => {
    const actions = found(workflows, /uses:\s*(.+)$/gm).filter(({ value }) => !value.startsWith('./'));

    expect(actions.length).toBeGreaterThan(0);
    expect(actions.filter(({ value }) => !/^[^@\s]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(value))).toEqual([]);
  });

  // Dependabot doesn't update a workflow's services: that image would stay old.
  it('no workflow brings an image of its own', () => {
    expect(found(workflows, /^[ \t]*image:[ \t]*([^\s$]\S*)/gm)).toEqual([]);
  });

  // Dependabot takes it from packageManager: with another, it rewrites the
  // lockfile in a way that the CI's doesn't accept.
  it('pnpm is the same version everywhere', () => {
    const declared = found(['package.json', join('docs', 'site', 'package.json')], /"packageManager": "pnpm@([^"]+)"/g);
    const image = found(['Dockerfile'], /^ARG PNPM_VERSION=(\S+)/gm);
    const ci = found(workflows, /uses: pnpm\/action-setup@.*\n\s*with:\n\s*version: (\S+)/g);

    expect([declared.length, image.length]).toEqual([2, 1]);
    expect(ci.length).toBeGreaterThan(0);
    expect(new Set([...declared, ...image, ...ci].map(({ value }) => value)).size).toBe(1);
  });

  it('gh goes by its version and the hash of each package, from no repository of its own', () => {
    const version = found(['Dockerfile'], /^ARG GH_VERSION=(\d+\.\d+\.\d+)$/gm);
    const hashes = found(['Dockerfile'], /^ARG GH_SHA256_(?:AMD64|ARM64)=([0-9a-f]{64})$/gm);
    const repositories = found(['Dockerfile'], /(sources\.list|cli\.github\.com)/g);

    expect([version.length, new Set(hashes.map(({ value }) => value)).size]).toEqual([1, 2]);
    expect(repositories).toEqual([]);
  });

  it("Tailscale's CLI and its sidecar are the same version", () => {
    const tailscale = [...composeImages, ...found(['Dockerfile'], /^FROM (\S+)/gm)].map(({ value }) => value).filter((value) => value.startsWith('tailscale/'));

    expect(tailscale.length).toBeGreaterThan(1);
    expect(new Set(tailscale).size).toBe(1);
  });
});
