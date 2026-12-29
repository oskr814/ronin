import { appNameOf, portOf, problemsOf } from '@ui/app-file/problems.js';
import { readAppFile } from '@ui/app-file/read.js';
import type { AppFile } from '@ui/app-file/types.js';
import { revertTo, withVersion } from '@domains/runtime/manifest-store.js';
import { parseAgentBlock } from '@platform/agents/agent-setup/manifest.js';
import type { StoredManifest } from '@platform/agents/repo-context.js';
import { SettingsError } from './settings.js';

// The manifest ronin keeps for a repo that doesn't have its own (#925),
// written by a person in Ajustes → Repos (#1586), with its versions.
//
//   { appManifest: text, why? }   a new version, checked as a manifest
//   { appManifest: null }         takes it out, its history too
//   { appManifestRevert: at }     back to the earlier version made at `at`

type Change = { what: string; from: string; to: string };

// What an edit says when its author doesn't.
const MANUAL_WHY = 'Editado en Ajustes';

// A manifest in Ajustes' log: its apps, not its text.
function manifestLabel(text: string | null): string {
  if (text === null) return 'ninguno';

  const { file } = readAppFile(text);
  if (!file) return 'uno que no se lee';

  return file.apps.length ? `con ${file.apps.map(appNameOf).join(', ')}` : 'sin aplicaciones';
}

// Without the compose files of the repo: the form checks them, and a branch
// may bring the one a manifest already names.
function checked(text: string): AppFile {
  const { file, error } = readAppFile(text);
  if (!file) throw new SettingsError(error);

  const [problem] = Object.entries(problemsOf(file, null));
  if (problem) throw new SettingsError(`${problem[0]}: ${problem[1]}`);

  try {
    parseAgentBlock(file.agent, 'agent');
  } catch (e) {
    throw new SettingsError((e as Error).message);
  }

  return file;
}

// The apps that have another name now: the ones on the same port. What's set
// for an app is kept by its name, which is its command unless it has an alias.
function renamed(before: string | null, after: AppFile): Map<string, string> {
  const earlier = before === null ? undefined : readAppFile(before).file;
  const names = new Map<string, string>();
  for (const app of earlier?.apps ?? []) {
    const now = after.apps.find((other) => portOf(other) === portOf(app));
    if (now && appNameOf(now) !== appNameOf(app)) names.set(appNameOf(app), appNameOf(now));
  }

  return names;
}

// Its place in the portal and its bitácora follow the app to its new name.
function followNames(raw: Record<string, unknown>, names: Map<string, string>): void {
  if (names.size === 0) return;

  const nameOf = (id: string) => names.get(id) ?? id;
  const portal = raw.portal as { apps: Record<string, unknown> } | undefined;
  if (portal) portal.apps = Object.fromEntries(Object.entries(portal.apps).map(([id, app]) => [nameOf(id), app]));

  const knowledge = raw.knowledge as Record<string, unknown> | undefined;
  for (const key of ['portalOff', 'previews']) {
    const ids = knowledge?.[key];
    if (knowledge && Array.isArray(ids)) knowledge[key] = [...new Set((ids as string[]).map(nameOf))];
  }
}

export function applyManifestChange(raw: Record<string, unknown>, body: Record<string, unknown>, admin: string, changes: Change[]): void {
  const current = raw.appManifest as StoredManifest | undefined;
  const before = current?.text ?? null;

  if (body.appManifestRevert !== undefined) {
    if (typeof body.appManifestRevert !== 'string' || !current) throw new SettingsError('Falta la versión a la que volver.');
    let next: StoredManifest;
    try {
      next = revertTo(current, body.appManifestRevert, admin);
    } catch (error) {
      throw new SettingsError((error as Error).message);
    }
    followNames(raw, renamed(before, checked(next.text)));
    raw.appManifest = next;
    const after = next.text;
    if (after !== before) changes.push({ what: 'manifiesto guardado en ronin · volver a una versión', from: manifestLabel(before), to: manifestLabel(after) });
    return;
  }

  if (body.appManifest === undefined) return;

  if (body.appManifest !== null && typeof body.appManifest !== 'string') throw new SettingsError('El manifiesto es el texto de un ronin.app.json.');
  if (body.why !== undefined && typeof body.why !== 'string') throw new SettingsError('El motivo es una línea de texto.');
  const text = typeof body.appManifest === 'string' && body.appManifest.trim() ? body.appManifest : null;
  const file = text === null ? null : checked(text);
  if (before === text) return;

  if (text === null || !file) delete raw.appManifest;
  else {
    followNames(raw, renamed(before, file));
    const why = (typeof body.why === 'string' ? body.why.trim().split('\n')[0] : '') || MANUAL_WHY;
    raw.appManifest = withVersion(current, { text, by: admin, at: new Date().toISOString(), why });
  }
  changes.push({ what: 'manifiesto guardado en ronin', from: manifestLabel(before), to: manifestLabel(text) });
}
