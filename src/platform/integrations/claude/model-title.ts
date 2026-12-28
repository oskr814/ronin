// The name of a Claude model as a person reads it, with its version: «Opus 5.6»
// for claude-opus-5-6. An id written another way (a gateway's) stays as it is.
const MODEL_ID = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/;

function partsOf(id: string): { family: string; version: string } | null {
  const [, family, major, minor] = MODEL_ID.exec(id) ?? [];
  if (!family || !major) return null;

  return { family: family.charAt(0).toUpperCase() + family.slice(1), version: minor ? `${major}.${minor}` : major };
}

export function claudeModelTitle(id: string): string {
  const parts = partsOf(id);

  return parts ? `${parts.family} ${parts.version}` : id;
}

// The name claude gives an alias, with the version of the model it resolves
// to: since 2.1.358, at the latest, it says «Opus» alone.
export function versionedName(name: string, resolved: string | undefined): string {
  const parts = resolved ? partsOf(resolved) : null;
  if (!parts || name.includes(`${parts.family} ${parts.version}`)) return name;

  return name.replace(new RegExp(`\\b${parts.family}\\b(?! \\d)`), `${parts.family} ${parts.version}`);
}
