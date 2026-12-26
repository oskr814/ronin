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

describe('scripts/next-version.sh', () => {
  const next = (day: string, ...tags: string[]) =>
    execFileSync('bash', [join(import.meta.dirname, '../../scripts/next-version.sh'), day], { input: tags.join('\n'), encoding: 'utf8' }).trim();

  it('follows the last one of the day, by its number', () => {
    expect(next('2026.12.26', 'v2026.12.26-9', 'v2026.12.26-10', 'v2026.12.25-30', 'live-2026-12-26')).toBe('v2026.12.26-11');
    expect(next('2026.12.27', 'v2026.12.26-2')).toBe('v2026.12.27-1');
    expect(next('2026.12.27')).toBe('v2026.12.27-1');
  });
});
