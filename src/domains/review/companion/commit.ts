import { markWorkshopChanges, workshopChanges } from '@platform/agents/workshop.js';
import { headSha, type LiveCheckout } from '@platform/git/live-checkout.js';
import { commitChange, CommitRefused, dropEdits } from '@platform/git/workshop-commits.js';
import { straysSince, undoStrays, workshopPhoto, type Strays, type WorkshopPhoto } from '@platform/git/workshop-strays.js';
import { log } from '@platform/logger.js';
import { hookText, strayAnswer, strayNote, strayText } from './prompts.js';

// What a change asked of ronin leaves in a PR's workshop (#898, part 6):
// one commit, not pushed, of what the agent wrote. The companion's changes
// and the chat's in Cambiar (#1079) make it the same way.

// What the agent may run besides `ronin-act`, as its clone's sealed user:
// the tools a repository builds and checks itself with, for the tests of
// what it changed and for what a refused commit asks (a package of the
// monorepo built before the linter reads its types). The same user's runs of ronin run anything, sealed as this. What
// goes in the commit is what it wrote with Edit and Write, and deleted with
// `git rm`. What these commands leave may be its change or a build: the agent
// says which (#1561, settleStrays).
export const BUILD_COMMANDS = [
  'pnpm',
  'npm',
  'npx',
  'yarn',
  'bun',
  'make',
  'bundle',
  'uv',
  'poetry',
  'go',
  'cargo',
  'mvn',
  'gradle',
  './gradlew',
  'composer',
  // The interpreters and test runners a repository calls by their name (#1146):
  // no more than `npx` or `make` already run, and as the same sealed user.
  'node',
  'deno',
  'python',
  'python3',
  'pytest',
  'php',
  'phpunit',
  'vendor/bin/phpunit',
  './vendor/bin/phpunit',
  'ruby',
  'rake',
  'rails',
  'bin/rails',
  './bin/rails',
  'rspec',
  'dotnet',
];

// How many times the agent gets what a refused commit's hooks printed, to
// fix it, before the change fails.
export const HOOK_RETRIES = 2;

// What a turn of the agent changes in the workshop.
export interface TurnEdits {
  // The files its tools wrote, with more as it fixes what the hooks refuse.
  edited: Set<string>;
  // The workshop before it, to tell what its commands changed; null when it
  // couldn't be read: then only what its tools wrote counts.
  before: WorkshopPhoto | null;
}

export interface Asked {
  turn: TurnEdits;
  subject: string;
  body: string;
  branch: string;
  // For the log: whose change it is.
  label: string;
  // The agent again, in the same turn: what the hooks printed, or what its commands changed.
  ask(text: string): Promise<{ ok: boolean; reply: string }>;
}

export interface Committed {
  // The commit, or null when the agent wrote nothing.
  made: { sha: string; files: string[] } | null;
  // What the answer has to say of the files its commands changed; null when nothing.
  note: string | null;
}

export async function startTurn(checkout: LiveCheckout): Promise<TurnEdits> {
  const before = await workshopPhoto(checkout).catch((error) => {
    log.error(`taller ${checkout.dir}: no se pudo leer cómo estaba antes del cambio`, error);

    return null;
  });

  return { edited: new Set(), before };
}

const straysOf = async (checkout: LiveCheckout, { edited, before }: TurnEdits): Promise<Strays> =>
  before
    ? straysSince(checkout, before, edited).catch((error) => {
        log.error(`taller ${checkout.dir}: no se pudo leer qué cambiaron los comandos`, error);

        return { changed: [], created: [] };
      })
    : { changed: [], created: [] };

// What the turn changed, thrown away: what its tools wrote and what its
// commands changed. A new file of a command stays, as a build's would.
export async function dropTurn(checkout: LiveCheckout, turn: TurnEdits): Promise<void> {
  const { changed } = await straysOf(checkout, turn);
  await dropEdits(checkout, [...turn.edited]);
  if (changed.length) await undoStrays(checkout, turn.before!, { changed, created: [] });
}

// What the agent's commands changed (#1561), once per file: the agent says
// whether it's its change, which goes in the commit, or not, and it's undone.
// Without an answer, a file of the repository goes in, where the person sees
// it and can undo it; a new one stays out, and the answer says so.
async function settleStrays(checkout: LiveCheckout, asked: Asked, seen: Set<string>, told: { taken: string[]; left: string[]; undone: string[] }) {
  const all = await straysOf(checkout, asked.turn);
  const strays: Strays = { changed: all.changed.filter((p) => !seen.has(p)), created: all.created.filter((p) => !seen.has(p)) };
  const paths = [...strays.changed, ...strays.created];
  if (!paths.length) return;

  log.info(`${asked.label}: ${paths.length} archivos cambiaron con un comando; se le pregunta al agente`);
  for (const path of paths) seen.add(path);
  const answer = await asked.ask(strayText(strays));
  const { include, discard } = strayAnswer(answer.ok ? answer.reply : '', paths);

  // As they are now: the agent may have written one, or undone it, itself.
  const now = await straysOf(checkout, asked.turn);
  const pick = (from: string[], those: string[]) => from.filter((path) => those.includes(path));
  await undoStrays(checkout, asked.turn.before!, { changed: pick(now.changed, discard), created: pick(now.created, discard) });
  told.undone.push(...pick(now.changed, discard));

  for (const path of pick([...now.changed, ...now.created], include)) asked.turn.edited.add(path);
  const silent = paths.filter((path) => !include.includes(path) && !discard.includes(path));
  for (const path of pick(now.changed, silent)) {
    asked.turn.edited.add(path);
    told.taken.push(path);
  }
  told.left.push(...pick(now.created, silent));
}

export async function commitAsked(checkout: LiveCheckout, asked: Asked): Promise<Committed> {
  const seen = new Set<string>();
  const told = { taken: [] as string[], left: [] as string[], undone: [] as string[] };

  // A commit the repository's hooks refuse goes back to the agent with
  // what they printed, as a person would read it, and is tried again.
  for (let attempt = 0; ; attempt++) {
    await settleStrays(checkout, asked, seen, told);
    try {
      const made = await commitChange(checkout, { paths: [...asked.turn.edited], subject: asked.subject, body: asked.body, branch: asked.branch });

      return { made, note: strayNote(told) };
    } catch (error) {
      if (!(error instanceof CommitRefused) || attempt >= HOOK_RETRIES) throw error;

      log.info(`${asked.label}: el hook rechazó el commit (${error.message}); el agente lo corrige`);
      const fixed = await asked.ask(hookText(error.output));
      if (!fixed.ok) throw error;
    }
  }
}

// The workshop says it has changes from the first one until they're sent,
// discarded or kept apart: nothing brings it back to origin meanwhile.
export async function markChanges(checkout: LiveCheckout, marks: { owner: string; pr: number }): Promise<void> {
  if (!(await workshopChanges(checkout.dir))) await markWorkshopChanges(checkout.dir, { ...marks, base: await headSha(checkout) });
}

// No changes left: the workshop is free for ronin's runs again.
export async function settleChanges(checkout: LiveCheckout): Promise<void> {
  const marks = await workshopChanges(checkout.dir);
  if (marks && (await headSha(checkout)) === marks.base) await markWorkshopChanges(checkout.dir, null);
}
