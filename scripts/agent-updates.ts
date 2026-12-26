// The agents' versions that agents.json could move to (#1490), for the weekly
// pull request (.github/workflows/agents.yml): writes them with pin-agent.ts,
// and what the pull request says. Only Node's own modules: the workflow runs
// it without installing anything.
//   node scripts/agent-updates.ts <the body's file>
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Package {
  'dist-tags': Record<string, string>;
  versions: Record<string, { deprecated?: string }>;
  time: Record<string, string>;
}

// What a version waits before it's taken, where npm has no `stable`: time
// for a bad one to be found out and taken back.
export const WAIT_DAYS = 3;
const DAY_MS = 86_400_000;

const parts = (version: string) => version.split('.').map(Number);

export function newer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, k) => n !== y[k]);

  return i >= 0 && x[i]! > y[i]!;
}

// The version to move to; null when the pinned one is it, or a later one.
export function wantedVersion(pkg: Package, current: string, now: Date): string | null {
  const settled = Object.keys(pkg.versions)
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && !pkg.versions[v]!.deprecated)
    .filter((v) => now.getTime() - Date.parse(pkg.time[v] ?? '') >= WAIT_DAYS * DAY_MS)
    .reduce<string | null>((best, v) => (!best || newer(v, best) ? v : best), null);
  const wanted = pkg['dist-tags'].stable ?? settled;

  return wanted && /^\d+\.\d+\.\d+$/.test(wanted) && newer(wanted, current) ? wanted : null;
}

export interface Update {
  name: string;
  package: string;
  from: string;
  to: string;
  // Days since the pinned one came out.
  behind: number;
}

export function bodyOf(updates: Update[]): string {
  const row = (u: Update) => `| ${u.name} | ${u.from} | [${u.to}](https://www.npmjs.com/package/${u.package}/v/${u.to}) | ${u.behind} días |`;

  return `Las versiones de los agentes que instala ronin, al día con npm (#1490).

| Agente | Antes | Ahora | La de antes salió hace |
| --- | --- | --- | --- |
${updates.map(row).join('\n')}

El check \`agents\` corre los programas reales contra una API inventada. No prueba el inicio de sesión, los límites de una suscripción ni la calidad del trabajo.

**Al aprobarlo se mergea solo,** cuando pasa el CI. Al actualizar ronin, cada instalación descarga las versiones nuevas de los agentes que tiene conectados. Si se cierra sin mergear, estas versiones no se vuelven a proponer.

Docs: no cambia nada visible.
`;
}

async function main(bodyFile: string): Promise<void> {
  const root = join(import.meta.dirname, '..');
  const pins = () => JSON.parse(readFileSync(join(root, 'agents.json'), 'utf8')) as Record<string, { name: string; package: string; version: string }>;
  const now = new Date();
  const updates: Update[] = [];
  for (const [kind, pin] of Object.entries(pins())) {
    const response = await fetch(`https://registry.npmjs.org/${pin.package}`);
    if (!response.ok) throw new Error(`npm respondió ${response.status} por ${pin.package}`);

    const pkg = (await response.json()) as Package;
    const to = wantedVersion(pkg, pin.version, now);
    if (!to) continue;

    execFileSync(process.execPath, [join(root, 'scripts/pin-agent.ts'), kind, to], { stdio: 'inherit' });
    const behind = Math.floor((now.getTime() - Date.parse(pkg.time[pin.version] ?? now.toISOString())) / DAY_MS);
    updates.push({ name: pin.name, package: pin.package, from: pin.version, to, behind });
  }

  if (!updates.length) return console.log('Las versiones de los agentes están al día.');

  writeFileSync(bodyFile, bodyOf(updates));
  const branch = `chore/agents-${Object.entries(pins())
    .map(([kind, pin]) => `${kind}-${pin.version}`)
    .join('-')}`;
  const title = `chore: ${updates.map((u) => `${u.name} ${u.to}`).join(' y ')} (#1490)`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `branch=${branch}\ntitle=${title}\n`);
  console.log(`${branch}\n${title}`);
}

if (import.meta.main) await main(process.argv[2] ?? '/dev/stdout');
