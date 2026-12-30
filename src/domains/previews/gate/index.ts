import type { Server } from 'node:http';
import { seesByEmail } from '@domains/access/by-email.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { servePort } from '../preview/publish.js';
import { createGate } from './gate.js';
import { PreviewPorts, readPorts } from './ports.js';
import { createWatch } from './watch.js';

const RETRY_MS = 30_000;

// Opens the gate, in ronin's server, and points at it the previews that
// were up before (from a version whose ports went straight to the app).
// Returns what closes it.
export async function startPreviewGate(): Promise<() => void> {
  const ports = new PreviewPorts();
  const watch = createWatch(seesByEmail);
  const gate: Server = createGate({
    behind: (port) => ports.behind(port),
    forget: () => ports.forget(),
    seen: (email, preview) => void watch(email, preview),
  });
  await new Promise<void>((resolve, reject) => {
    gate.once('error', reject);
    gate.listen(config.previewGatePort, '127.0.0.1', resolve);
  });
  gate.on('error', (error) => log.error('previews: falló su puerta de entrada', error));
  log.info(`previews: entran por 127.0.0.1:${config.previewGatePort}`);

  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const point = async () => {
    try {
      for (const port of (await readPorts()).keys()) await servePort(port);
    } catch (error) {
      log.error('previews: no se pudieron volver a publicar las que estaban arriba', error);
      if (!stopped) timer = setTimeout(() => void point(), RETRY_MS);
    }
  };
  void point();

  return () => {
    stopped = true;
    clearTimeout(timer);
    gate.close();
    gate.closeAllConnections();
  };
}
