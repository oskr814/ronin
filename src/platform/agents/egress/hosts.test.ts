import { describe, expect, it } from 'vitest';
import { allowedHost, hostOf, hostsFor, isAllowed, isLoopback } from './hosts.js';

describe('the sites of an agent', () => {
  it.each([
    ['Docs.Example.com.', 'docs.example.com'],
    ['[2001:DB8::1]', '2001:db8::1'],
    ['203.0.113.4', '203.0.113.4'],
    ['', null],
    ['a b.example.com', null],
    ['-example.com', null],
    [`${'a'.repeat(64)}.example.com`, null],
  ])('reads %j as %j', (given, host) => {
    expect(hostOf(given)).toBe(host);
  });

  it.each([
    [' Docs.Example.com ', 'docs.example.com'],
    ['*.example.com', '*.example.com'],
    ['*', null],
    ['*.com', null],
    ['localhost', null],
    ['https://example.com', null],
    ['example.com/ruta', null],
    ['example.com:443', null],
    ['a.*.example.com', null],
  ])('takes %j from an admin as %j', (given, host) => {
    expect(allowedHost(given)).toBe(host);
  });

  it('is allowed by its whole name, or as one under another', () => {
    const allowed = ['example.com', '*.docs.example.org'];

    expect(['example.com', 'v2.docs.example.org', 'a.b.docs.example.org'].every((h) => isAllowed(h, allowed))).toBe(true);
    expect(['a.example.com', 'example.com.evil.example', 'docs.example.org', 'evildocs.example.org'].some((h) => isAllowed(h, allowed))).toBe(false);
  });

  it("has its model's, or its gateway's instead, the registries and the repo's, and not GitHub", () => {
    const claude = hostsFor('claude', ['docs.example.com']);
    const gateway = hostsFor('claude', [], 'https://gateway.example.com:8443/v1');

    expect(claude).toEqual(expect.arrayContaining(['api.anthropic.com', 'registry.npmjs.org', 'docs.example.com']));
    expect(claude).not.toContain('chatgpt.com');
    expect(claude.some((h) => h.includes('github'))).toBe(false);
    expect(gateway).toContain('gateway.example.com');
    expect(gateway).not.toContain('api.anthropic.com');
  });

  it('knows its own machine', () => {
    expect(['localhost', 'app.localhost', '127.0.0.1', '127.8.0.1', '::1'].every(isLoopback)).toBe(true);
    expect(['127.0.0.1.example.com', 'localhost.example.com', '10.0.0.1'].some(isLoopback)).toBe(false);
  });
});
