import { appNameOf, portOf } from '@ui/app-file/problems.js';
import type { AppEntry, AppFile } from '@ui/app-file/types.js';
import type { RepoApp } from '@apps/dashboard/src/pages/settings/model.js';

// What's set for an app that's being edited: the saved one on its port, or
// with its name when it's the port that changed. Undefined for a new one.
export function appOfEntry(app: AppEntry, saved: AppFile | undefined, known: RepoApp[]): RepoApp | undefined {
  const port = portOf(app);
  const before = saved?.apps.find((other) => port !== null && portOf(other) === port) ?? saved?.apps.find((other) => appNameOf(other) === appNameOf(app));

  return before && known.find(({ id }) => id === appNameOf(before));
}
