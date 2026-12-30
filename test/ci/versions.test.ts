import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bodyOf, newer, wantedVersion, type Package } from '../../scripts/agent-updates.js';

// The versions the workflows propose (#1490): the agents', every Monday, and ronin's, every Thursday.

const NOW = new Date('2026-12-28T13:00:00Z');

function pkg(times: Record<string, string>, opts: { stable?: string; deprecated?: string[] } = {}): Package {
  return {
    'dist-tags': { latest: 'x', ...(opts.stable ? { stable: opts.stable } : {}) },
    versions: Object.fromEntries(Object.keys(times).map((v) => [v, opts.deprecated?.includes(v) ? { deprecated: 'no usar' } : {}])),
    time: times,
  };
}

describe('scripts/agent-updates.ts', () => {
  it('compares versions by their numbers', () => {
    expect([newer('0.10.0', '0.9.9'), newer('1.0.0', '1.0.0'), newer('2.1.99', '2.1.304')]).toEqual([true, false, false]);
  });

  it("takes npm's stable, never one before the pinned", () => {
    const times = { '2.1.352': '2026-12-17T00:00:00Z', '2.1.358': '2026-12-24T00:00:00Z' };

    expect(wantedVersion(pkg(times, { stable: '2.1.352' }), '2.1.304', NOW)).toBe('2.1.352');
    expect(wantedVersion(pkg(times, { stable: '2.1.352' }), '2.1.352', NOW)).toBeNull();
    expect(wantedVersion(pkg(times, { stable: '2.1.352' }), '2.1.358', NOW)).toBeNull();
  });

  it('without a stable, takes the last one that has been out for some days, neither a prerelease nor a withdrawn one', () => {
    const times = {
      '0.179.0': '2026-12-17T00:00:00Z',
      '0.180.0': '2026-12-23T00:00:00Z',
      '0.180.1': '2026-12-24T00:00:00Z',
      '0.181.0': '2026-12-27T00:00:00Z',
      '0.182.0-alpha.1': '2026-12-20T00:00:00Z',
    };

    expect(wantedVersion(pkg(times, { deprecated: ['0.180.1'] }), '0.175.0', NOW)).toBe('0.180.0');
  });

  it('says what changes in the pull request', () => {
    const body = bodyOf([{ name: 'Codex', package: '@openai/codex', from: '0.175.0', to: '0.180.0', behind: 19 }]);

    expect(body).toContain('| Codex | 0.175.0 | [0.180.0](https://www.npmjs.com/package/@openai/codex/v/0.180.0) | 19 días |');
  });
});

const run = (script: string, args: string[], tags: string[]) =>
  execFileSync('bash', [join(import.meta.dirname, '../../scripts', script), ...args], { input: tags.join('\n'), encoding: 'utf8', stdio: 'pipe' }).trim();

describe('scripts/next-version.sh', () => {
  const next = (day: string, ...tags: string[]) => run('next-version.sh', [day], tags);
  const candidate = (day: string, ...tags: string[]) => run('next-version.sh', [day, 'rc'], tags);

  it('follows the last one of the day, by its number', () => {
    expect(next('2026.12.26', 'v2026.12.26-9', 'v2026.12.26-10', 'v2026.12.25-30', 'live-2026-12-26')).toBe('v2026.12.26-11');
    expect(next('2026.12.27', 'v2026.12.26-2')).toBe('v2026.12.27-1');
    expect(next('2026.12.27')).toBe('v2026.12.27-1');
  });

  it("counts a day's candidates apart from its versions", () => {
    expect(next('2026.12.21', 'v2026.12.21-rc.3')).toBe('v2026.12.21-1');
    expect(candidate('2026.12.21', 'v2026.12.21-rc.9', 'v2026.12.21-rc.10', 'v2026.12.20-4')).toBe('v2026.12.21-rc.11');
    expect(candidate('2026.12.21')).toBe('v2026.12.21-rc.1');
  });

  it('gives no candidate for a day that already has a version', () => {
    expect(() => candidate('2026.12.21', 'v2026.12.21-1')).toThrow('Ya hay una versión del 2026.12.21');
  });
});

describe('scripts/candidates.sh', () => {
  const pending = (...tags: string[]) => run('candidates.sh', ['pending'], tags);
  const before = (version: string, ...tags: string[]) => run('candidates.sh', ['before', version], tags).split('\n').filter(Boolean);

  it('has pending the last candidate, by its number', () => {
    expect(pending('v2026.12.21-rc.10', 'v2026.12.21-rc.9', 'v2026.12.16-1', 'live-2026-12-30')).toBe('v2026.12.21-rc.10');
  });

  it.each([
    ['the version it became, days later', ['v2026.12.21-rc.1', 'v2026.12.23-1']],
    ['the version it became, the same day', ['v2026.12.23-rc.1', 'v2026.12.23-1']],
    ['an urgent version it does not have', ['v2026.12.20-rc.1', 'v2026.12.22-1']],
    ['no candidate', ['v2026.12.22-1']],
    ['no tags', []],
  ])('has none pending with %s', (_, tags) => {
    expect(pending(...tags)).toBe('');
  });

  it('a version leaves behind the ones before it, not the ones after nor other versions', () => {
    const tags = ['v2026.12.24-rc.1', 'v2026.12.23-rc.1', 'v2026.12.20-rc.1', 'v2026.12.16-1'];

    expect(before('v2026.12.23-1', ...tags)).toEqual(['v2026.12.20-rc.1', 'v2026.12.23-rc.1']);
    expect(before('v2026.12.23-1')).toEqual([]);
  });

  it('refuses what is not a version', () => {
    expect(() => before('prueba')).toThrow('uso:');
  });
});

describe('scripts/old-candidates.jq', () => {
  const image = (id: number, created_at: string, ...tags: string[]) => ({ id, created_at, metadata: { container: { tags } } });

  it("takes only old candidates' images, never what a version or the cache may need", () => {
    const OLD = '2026-10-01T00:00:00Z';
    const images = [
      image(1, OLD, 'v2026.10.01-rc.1'),
      image(2, OLD, 'v2026.10.01-rc.1-amd64'),
      image(3, '2026-12-20T00:00:00Z', 'v2026.12.20-rc.1'),
      image(4, OLD, 'v2026.10.01-1'),
      image(5, OLD, 'v2026.10.01-rc.2', 'v2026.10.02-1'),
      image(6, OLD),
      image(7, OLD, 'cache-amd64'),
    ];

    const out = execFileSync('jq', ['-r', '--arg', 'limit', '2026-11-01T00:00:00Z', '-f', join(import.meta.dirname, '../../scripts/old-candidates.jq')], {
      input: JSON.stringify(images),
      encoding: 'utf8',
    });

    expect(out.trim().split('\n')).toEqual(['1 v2026.10.01-rc.1', '2 v2026.10.01-rc.1-amd64']);
  });
});
