import type { IncomingMessage } from 'node:http';
import { config } from '@platform/config/config.js';
import { getUser } from '@domains/access/accounts.js';
import type { PersonEnv, PortalConfig } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import { readPortalSession } from '@domains/access/session.js';

// What the portal's routes (routes.ts, routes-requests.ts) share: how it's
// set up, and who's asking.

// What's missing for the portal to run; empty means it can.
export function missingPortalConfig(portal: PortalConfig): string[] {
  const missing: string[] = [];
  if (!portal.url) missing.push('PORTAL_URL');
  if (portal.sessionSecret.length < 32) missing.push('PORTAL_SESSION_SECRET (32+ caracteres)');
  return missing;
}

// Whether people can ask somewhere: in the dashboard, with its setting on
// (#1484), or in the portal, once it's configured.
export const requestsEnabled = (): boolean => config.requestsInDashboard || missingPortalConfig(config.portal).length === 0;

// The account behind a request's cookie: it exists, isn't disabled, and its
// password hasn't changed since the cookie was made.
// Who's behind a request: who the listener says, or the portal's cookie.
export const personOf = async (env: PersonEnv['Bindings'], portal: PortalConfig): Promise<PortalUser | null> =>
  env.person ?? (await portalUser(env.incoming, portal));

export async function portalUser(req: IncomingMessage, portal: PortalConfig): Promise<PortalUser | null> {
  const session = readPortalSession(req, portal.sessionSecret);
  if (!session) return null;
  const user = await getUser(session.userId);
  return user && !user.disabled && user.passwordHash && user.sessionVersion === session.version ? user : null;
}
