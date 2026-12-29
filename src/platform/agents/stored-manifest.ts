import { join } from 'node:path';
import { bringsApps } from '@ui/app-file/read.js';
import { host } from '@platform/host/host.js';
import { fenceBlock } from './prompts.js';
import { activeRepo } from './repo-context.js';

// The manifest ronin keeps for the repo (#925): not in the checkout, so the
// run gets it in its prompt, for whatever it would read in ronin.app.json
// (an app's folder, its seeds). The repo's own, once it brings the apps up,
// is the one that counts (#1586), and the run finds it by itself.
export async function storedManifestLine(dir: string): Promise<string> {
  const text = activeRepo().appManifest?.text;
  if (!text) return '';

  const own = await host()
    .fs.readFile(join(dir, 'ronin.app.json'), 'utf8')
    .catch(() => null);
  if (own !== null && bringsApps(own)) return '';

  return `ronin keeps this repo's app manifest itself, outside the repo: it is what ronin brings the apps up with. Wherever you would read ronin.app.json, read this one instead (a ronin.app.json in the checkout, if there is one, is not what ronin uses), and never add it to the repo: ${fenceBlock('MANIFEST', text)}`;
}
