import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { appStateDir, maskVars, type AppVars } from '@domains/runtime/app.js';

// appUp failed on a step. What it says goes to whoever asked for the
// preview: the manifest is a person's (#1586), and it's tried once.
export class AppUpFailure extends Error {
  constructor(
    message: string,
    // The variables it says it lacks (missing-vars.ts).
    readonly missing: string[] = [],
  ) {
    super(message);
    this.name = 'AppUpFailure';
  }
}

// The end of each of the app's logs (up.log, each `start`'s), without the
// values of its variables, taken out before it's cut.
export async function failureLogs(dir: string, vars: AppVars = {}, maxChars = 6_000): Promise<string> {
  const stateDir = await appStateDir(dir);
  const names = await host()
    .fs.readdir(stateDir)
    .catch(() => [] as string[]);
  const parts: string[] = [];
  for (const name of names.filter((n) => n.endsWith('.log')).sort()) {
    const text = await host()
      .fs.readFile(join(stateDir, name), 'utf8')
      .catch(() => '');
    if (text.trim())
      parts.push(
        `==> ${name} <==\n${maskVars(text, vars)
          .trim()
          .slice(-Math.floor(maxChars / 2))}`,
      );
  }

  return parts.join('\n\n').slice(-maxChars);
}
