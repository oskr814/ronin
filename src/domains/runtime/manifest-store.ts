import type { ManifestVersion, StoredManifest } from '@platform/agents/repo-context.js';

// The versions of the manifest ronin keeps for a repo (#925): the current
// one in the repo's `appManifest`, and the ones before it in its `history`,
// newest first. Each says who made it (a person's login, or `ronin` in the ones its
// agent wrote before #1586), why, and when. It lives where the repo's configuration does, its
// project's `config` in the database: a manifest is a few KB, and a bounded
// history fits there without a table of its own.

// How many earlier versions are kept.
export const MANIFEST_HISTORY_MAX = 20;

// A version without its history: what goes into a history.
const versionOf = ({ text, by, at, why }: ManifestVersion): ManifestVersion => ({ text, by, at, ...(why ? { why } : {}) });

// `next` as the current version, with `current` the first of its history.
// The same text is no new version: `current` stays as it was.
export function withVersion(current: StoredManifest | null | undefined, next: ManifestVersion): StoredManifest {
  if (current?.text === next.text) return current;

  const history = current ? [versionOf(current), ...(current.history ?? [])].slice(0, MANIFEST_HISTORY_MAX) : [];

  return { ...versionOf(next), ...(history.length ? { history } : {}) };
}

// Back to the earlier version made at `at`, as a new version by `by`: the
// one that was current stays in the history, so going back can be undone.
export function revertTo(current: StoredManifest, at: string, by: string, now = new Date()): StoredManifest {
  const target = (current.history ?? []).find((v) => v.at === at);
  if (!target) throw new Error('Esa versión del manifiesto ya no está en el historial.');

  return withVersion(current, { text: target.text, by, at: now.toISOString(), why: `Volver a la versión del ${at.slice(0, 10)}` });
}
