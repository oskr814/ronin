import { TEST_STEPS_TITLE } from '@platform/agents/prompts.js';

// The data script of a PR opened before ronin kept the SQL itself (#898,
// part 5b; #1586): the agent that wrote the code
// leaves, in «Cómo probar», the SQL that inserts what its «Datos» ask for
// on top of the base seed, headed by where it runs:
//
//   ```sql
//   -- servicio: db
//   -- comando: psql -v ON_ERROR_STOP=1 -U app -d app
//   BEGIN; … COMMIT;
//   ```
//
// The preview runs it as is, without an agent; the agent only steps in
// when there's none, or it fails (data.ts).

export interface DataScript {
  service: string;
  command: string;
  sql: string;
  // The «Datos» of «Cómo probar», one line each: what the script leaves ready.
  data: string[];
}

// Only an SQL client, with plain arguments: what runs comes from a PR's
// description, in the app's container, so no shell in it.
const CLIENT = /^(psql|mysql|mariadb|sqlite3)(\s+[\w@./:=,-]+)*$/;
const SERVICE = /^[\w.-]+$/;

export function validScriptCommand(command: string): boolean {
  return CLIENT.test(command.trim());
}

// «Cómo probar» of a PR's description: what's inside its <details>, or under
// its own heading, up to the next one as high (#1586).
export function testSteps(body: string): string | null {
  const folded = body.search(new RegExp(`<summary>[^\\S\\n]*(<b>)?\\s*${TEST_STEPS_TITLE}\\s*(</b>)?\\s*</summary>`, 'i'));
  if (folded >= 0) {
    const end = body.indexOf('</details>', folded);
    return body.slice(folded, end < 0 ? undefined : end);
  }

  const heading = body.match(new RegExp(`^(#{1,6})[^\\S\\n]+${TEST_STEPS_TITLE}[^\\S\\n]*:?[^\\S\\n]*$`, 'im'));
  if (!heading) return null;

  const rest = body.slice(heading.index! + heading[0].length);
  const next = outsideFences(rest).search(new RegExp(`^#{1,${heading[1]!.length}}\\s`, 'm'));
  return next < 0 ? rest : rest.slice(0, next);
}

// The same text with what its code fences hold blanked, at the same
// positions: a `# comment` in one is no heading.
const outsideFences = (text: string) => text.replace(/^```[\s\S]*?(^```|$(?![\s\S]))/gm, (block) => block.replace(/[^\n]/g, ' '));

export function dataScriptOf(body: string): DataScript | null {
  const steps = testSteps(body);
  const block = steps?.match(/```sql[^\n]*\n([\s\S]*?)```/);
  if (!steps || !block) return null;

  const sql = block[1];
  const service = sql.match(/^--\s*servicio:\s*(\S+)\s*$/m)?.[1];
  const command = sql.match(/^--\s*comando:\s*(.+?)\s*$/m)?.[1];
  if (!service || !command || !SERVICE.test(service) || !validScriptCommand(command)) return null;

  const data = datosOf(steps)
    .split('\n')
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1]?.trim())
    .filter((l): l is string => Boolean(l));

  return { service, command: command.trim(), sql, data };
}

// What «Datos» of «Cómo probar» says, in bold or as a heading, up to the next one.
export const datosOf = (steps: string) =>
  steps.match(/^[^\S\n]*(?:\*\*Datos(?::\*\*|\*\*:?)|#{1,6}[^\S\n]+Datos[^\S\n]*:?[^\S\n]*$)([\s\S]*?)(?=\n\s*\*\*|\n#{1,6}\s|$(?![\s\S]))/m)?.[1] ?? '';

// Whether it has anything to do besides «Datos».
const hasSteps = (steps: string) => /^\s*(\d+[.)]|[-*])\s+\S/m.test(steps.replace(datosOf(steps), ''));

// How the agent that writes the code says nothing beyond the base seed is
// needed ("Los del seed base.", platform/agents/prompts.ts), and the ways a
// person says the same. All of «Datos» has to say it: «Los del seed base y
// un pedido vencido» asks for more.
const SEED_ONLY = [
  /^(solo |nada mas que )?(con )?(los|las|lo) (del|de los) seeds? base( alcanzan| bastan| alcanza| basta)?$/,
  /^(solo |con )?(los |las )?(usuarios|datos|registros) (del|de los) seeds?( base)?$/,
  /^(solo )?(el |los )?seeds? base$/,
  /^(nada|ninguno|ninguna|no hacen falta|no hace falta|no se necesitan)( datos)?( mas)?$/,
];

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/[.,;:!_*`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Whether the PR is tried with the base seed as is: its «Datos» say so, or
// its description has neither «Datos» nor steps to try. Data is never
// deduced from the diff (#1586): who tries it asks for more in the chat.
export function seedIsEnough(body: string): boolean {
  const steps = testSteps(body);
  if (!steps) return true;

  const datos = plain(datosOf(steps));

  return datos === '' ? !hasSteps(steps) : SEED_ONLY.some((re) => re.test(datos));
}

// What prepares a new preview's data: nothing, when the base seed is
// enough and nobody asked for more; the PR's script, when it has one; the
// agent otherwise. `always`: the agent even when «Cómo probar» asks for
// nothing (config.previewPrepareDataAlways).
export type DataPlan = { kind: 'seed' } | { kind: 'script'; script: DataScript } | { kind: 'agent' };

export function dataPlan(body: string, opts: { instruction?: string; always?: boolean } = {}): DataPlan {
  if (opts.instruction?.trim()) return { kind: 'agent' };

  const script = dataScriptOf(body);
  if (script) return { kind: 'script', script };
  if (!opts.always && seedIsEnough(body)) return { kind: 'seed' };

  return { kind: 'agent' };
}
