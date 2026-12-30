import type { AppFile, ComposeFiles, ComposeService, FoundService } from './types.js';

// The names Docker looks for, in its order: a file with one of them doesn't
// have to be named.
export const STANDARD_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

export const standardFile = (found: ComposeFiles) => STANDARD_FILES.find((name) => name in found);

// The file an app file uses: the one it names, or the repo's standard one.
// Empty when there's none to use.
export const composeFileOf = (file: AppFile, found: ComposeFiles) => file.compose?.file || standardFile(found) || '';

// The repo's files, the standard one first.
export function composeFileNames(found: ComposeFiles): string[] {
  const standard = standardFile(found);

  return Object.keys(found).sort((a, b) => Number(b === standard) - Number(a === standard) || a.localeCompare(b));
}

// What a new app file starts with: the repo's only compose, already chosen.
export function startCompose(found: ComposeFiles): Pick<AppFile, 'compose'> {
  const names = composeFileNames(found);
  if (names.length === 0) return {};

  const only = names.length === 1 && names[0] !== standardFile(found) ? names[0] : undefined;

  return { compose: only ? { file: only } : {} };
}

// The services an app file asks for. Without choosing, the ones Docker brings
// up by itself: those with no profile (#1636).
export const chosenServices = (file: AppFile, services: FoundService[]): ComposeService[] =>
  file.compose?.services ?? services.filter((s) => !s.profiles?.length).map(({ name }) => ({ name }));

// The services Docker brings up with one, because it depends on them.
export function broughtBy(service: string, file: string, found: ComposeFiles): string[] {
  const services = found[file] ?? [];
  const out = new Set<string>();
  const add = (name: string) => {
    for (const next of services.find((s) => s.name === name)?.dependsOn ?? []) {
      if (next === service || out.has(next)) continue;
      out.add(next);
      add(next);
    }
  };
  add(service);

  return [...out];
}
