import { readAppFile } from '@ui/app-file/read.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { askBaseData, baseDataView, type BaseDataView } from '@domains/runtime/base-data.js';
import { SettingsError } from './settings.js';

// The base its previews start from (#1586), next to the repo's manifest in
// Ajustes: how it's going, and a new one when someone asks or saves the
// manifest.

const entryOf = (repo: string, entries: RepoEntry[]): RepoEntry => {
  const entry = entries.find((e) => e.productRepo === repo);
  if (!entry) throw new SettingsError('Ese repositorio no está en ronin.', { status: 404 });

  return entry;
};

export async function repoBaseData(repo: string, entries: RepoEntry[]): Promise<{ previews: boolean; base: BaseDataView | null }> {
  const entry = entryOf(repo, entries);

  return { previews: config.previewsEnabled, base: await withActiveRepo(entry, () => baseDataView()) };
}

export async function prepareRepoBase(admin: string, repo: string, entries: RepoEntry[]): Promise<{ asked: true }> {
  entryOf(repo, entries);
  if (!config.previewsEnabled) throw new SettingsError('Las previews están apagadas: se encienden en General → Experimental.', { status: 409 });

  await askBaseData(repo, admin);

  return { asked: true };
}

// After saving `text`. Never throws: the manifest is saved, and the first
// preview asks for the base it doesn't find.
export async function prepareAfterSave(admin: string, repo: string, text: string | null): Promise<void> {
  if (!config.previewsEnabled || text === null) return;
  if (!readAppFile(text).file?.commands?.some((command) => command.data)) return;

  await askBaseData(repo, admin).catch((error) => log.error(`repositorios: no se pudo pedir la base de ${repo}`, error));
}
