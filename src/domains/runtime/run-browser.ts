import type { AppDefinition } from '@domains/runtime/types.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';

// The browsers an agent uses an app with: the MCP server of each viewport and
// the origins it may reach.

export function mcpServer(app: AppDefinition, viewport: 'desktop' | 'mobile', storageState: string, outputDir: string, origins: string[]) {
  const vp = app.viewports[viewport];
  return host().browserMcp([
    // The server's default is the Google Chrome channel, which a runner
    // host usually doesn't have: the same Chromium as browser.ts.
    '--browser',
    'chromium',
    ...(config.chromiumPath ? ['--executable-path', config.chromiumPath] : []),
    '--headless',
    '--isolated',
    '--storage-state',
    storageState,
    ...(vp.isMobile ? ['--device', 'iPhone 13', '--viewport-size', `${vp.width}x${vp.height}`] : ['--viewport-size', `${vp.width}x${vp.height}`]),
    '--output-dir',
    outputDir,
    // They only reach the app and its own services.
    '--allowed-origins',
    origins.join(';'),
  ]);
}

export function originsOf(baseUrl: string, ports: Record<string, Record<string, number>>, named: Record<string, number>): string[] {
  const origins = new Set([new URL(baseUrl).origin]);
  for (const byTarget of Object.values(ports)) for (const port of Object.values(byTarget)) origins.add(`http://127.0.0.1:${port}`);
  for (const port of Object.values(named)) origins.add(`http://127.0.0.1:${port}`);
  return [...origins].flatMap((o) => [o, o.replace('127.0.0.1', 'localhost')]);
}
