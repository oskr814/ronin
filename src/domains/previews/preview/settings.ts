import type { AppDefinition } from '@domains/runtime/types.js';

// What the commands of the manifest fix in the app's environment
// (`TENANT=demo pnpm dev`): a tenant or a user named there is where the data
// has to be, or whoever tries the preview doesn't see it.

// Never what its name says is a secret, nor an address with its password.
const SECRET = /PASS|PWD|SECRET|TOKEN|KEY|CREDENTIAL|DSN|DATABASE_URL/i;
const WITH_PASSWORD = /:\/\/[^/\s]*@/;

const ASSIGNED = /(?<![^\s;&|(])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|)]*)/g;

export function appSettings(app: Pick<AppDefinition, 'steps'>): string[] {
  const commands = app.steps.flatMap((step) => ('start' in step ? [step.start] : 'run' in step ? [step.run] : []));
  const all = commands.flatMap((command) => [...command.matchAll(ASSIGNED)].map(([, name, value]) => [name!, value!.replace(/^(["'])(.*)\1$/, '$2')] as const));

  return [...new Set(all.filter(([name, value]) => value && !SECRET.test(name) && !WITH_PASSWORD.test(value)).map(([name, value]) => `${name}=${value}`))];
}
