// The sites an agent may go out to: its model's, the package registries and
// the ones an admin adds to its repo (Ajustes → the repo, `egressHosts`).

// GitHub isn't here: what an agent needs of it goes through ronin's actions.
const MODEL_HOSTS: Record<string, string[]> = {
  claude: ['api.anthropic.com', 'platform.claude.com'],
  codex: ['api.openai.com', 'chatgpt.com', 'auth.openai.com'],
};

const REGISTRY_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'rubygems.org',
  'index.crates.io',
  'static.crates.io',
  'proxy.golang.org',
  'sum.golang.org',
  'api.nuget.org',
  'repo.maven.apache.org',
  'repo1.maven.org',
  'plugins.gradle.org',
  'packagist.org',
  'repo.packagist.org',
];

export const MAX_EGRESS_HOSTS = 100;

const LABEL = '[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?';
const HOST = new RegExp(`^${LABEL}(\\.${LABEL})*$`);
const ALLOWED = new RegExp(`^(\\*\\.)?${LABEL}(\\.${LABEL})+$`);

// A host as it's compared and kept: lower case, without its final dot or an
// IPv6's brackets; null for what isn't one.
export function hostOf(given: string): string | null {
  const host = given
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '');
  if (host.length > 253) return null;

  return HOST.test(host) || /^[0-9a-f:.]*:[0-9a-f:.]*$/.test(host) ? host : null;
}

// One an admin writes: a host, or `*.` and a host for all under it. Null if it's neither.
export function allowedHost(given: string): string | null {
  const host = given.trim().toLowerCase().replace(/\.$/, '');

  return host.length <= 253 && ALLOWED.test(host) ? host : null;
}

export const isLoopback = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);

export function isAllowed(host: string, allowed: readonly string[]): boolean {
  return allowed.some((one) => (one.startsWith('*.') ? host.endsWith(one.slice(1)) : host === one));
}

export const gatewayHost = (gateway: string | null): string | null => (gateway ? hostOf(URL.parse(gateway)?.hostname ?? '') : null);

// What a repo's agents reach: `gateway`, the address of the one in front of
// its models (#1302), which goes instead of the provider's.
export function hostsFor(kind: string, repoHosts: readonly string[] = [], gateway: string | null = null): string[] {
  const own = gatewayHost(gateway);

  return [...(gateway ? (own ? [own] : []) : (MODEL_HOSTS[kind] ?? [])), ...REGISTRY_HOSTS, ...repoHosts];
}
