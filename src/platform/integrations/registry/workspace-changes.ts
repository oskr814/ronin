import { notifyChange } from '@platform/events/changes.js';
import { log } from '@platform/logger.js';
import { forgetCodeOf } from './code-of.js';
import { forgetIssuesOf } from './issues-of.js';
import { forgetChangedConnections } from './registry.js';

// A workspace's repos or its integrations changed in this process: what it
// kept of them is read again now, not a minute later (watchGithubToken, which
// is what the other processes wait for), and the dashboard is told.
export async function workspacesChanged(): Promise<void> {
  forgetCodeOf();
  forgetIssuesOf();
  await forgetChangedConnections().catch((error) => log.error('integraciones: no se pudo ver qué conexiones cambiaron', error));

  notifyChange({ type: 'workspaces' });
}
