import { log } from '@platform/logger.js';
import { crashedServices, maskVars, type AppVars, type CrashedService } from '@domains/runtime/app.js';
import { checkInBrowser, type BrowserFindings } from '@domains/runtime/browser-check.js';
import type { AppSession } from '@domains/runtime/types.js';

// Before a preview's URL is handed over: whether its services are still up
// and its page opens, as for whoever tries it. Every step of the manifest
// may go well and the app still not work: the page calls an API where only
// a developer's machine has it. No agent, and seconds when nothing is wrong.

export function crashLine(c: CrashedService): string {
  if (c.oom) return `El servicio \`${c.service}\` se cayó por falta de memoria.`;
  if (c.heap) return `El servicio \`${c.service}\` se cayó: Node se quedó sin memoria (\`heap out of memory\`).`;

  return `El servicio \`${c.service}\` se cayó${c.exitCode === null ? '' : ` (código ${c.exitCode})`}.`;
}

// What's wrong, for whoever reads it, one per line.
export function problemsOf(found: BrowserFindings, crashed: CrashedService[]): string[] {
  return [
    ...found.unreachable.map((c) => `La página llama a \`${c}\`, una dirección a la que no llega quien abre la preview.`),
    ...found.failed.map((c) => `Falló \`${c}\`.`),
    ...found.serverErrors.map((c) => `La aplicación respondió con un error a \`${c}\`.`),
    ...crashed.map(crashLine),
  ];
}

// Null when all is well, or when it couldn't be checked: a check that
// fails on its own never holds a preview.
export async function checkPreview(prNumber: number, session: AppSession, url: string, vars: AppVars): Promise<string[] | null> {
  try {
    const found = await checkInBrowser(session, url);
    const lines = problemsOf(found, await crashedServices(session.dir)).map((line) => maskVars(line, vars));
    if (lines.length === 0) return null;

    log.info(`preview pull request #${prNumber}: la comprobación encontró ${lines.length} problema(s): ${lines[0]}`);

    return lines;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo comprobar si funciona, se entrega sin comprobar`, error);
    return null;
  }
}
