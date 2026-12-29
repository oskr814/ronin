import { activeRepo } from '@platform/agents/repo-context.js';
import { mainApp } from '@domains/runtime/box/definition.js';
import { appsFor, manifestWith, upAppsOf } from '@domains/runtime/apps-up.js';
import { appsTouched, parseAppManifest, publicUrl } from '@domains/runtime/manifest.js';
import type { AppSession } from '@domains/runtime/types.js';
import { appNameOf, isPage, portOf } from '@ui/app-file/problems.js';
import { readAppFile } from '@ui/app-file/read.js';
import { resolvePreviewArgs } from './manifest.js';

export interface ChosenApps {
  // The page that opens.
  appName: string;
  // The ones asked for or, without them, the ones the pull request is about.
  chosen: string[];
  // The manifest it comes up with: those, and what they need.
  manifest: string;
  instruction?: string;
}

// What a preview brings up: what the person named wins over what the change says.
export async function chooseApps(raw: string, args: string | undefined, changed: string[], sha: string): Promise<ChosenApps> {
  // Says what's wrong with it, if anything.
  const { apps: definitions } = parseAppManifest(raw);
  const file = readAppFile(raw).file!;
  const { names, instruction } = resolvePreviewArgs(args, file.apps.map(appNameOf));
  const apps = names.length ? [] : await upAppsOf(file, activeRepo().productRepoPath, sha);
  const chosen = names.length ? names : appsFor(apps, changed).flatMap((choice) => (choice.on ? [choice.name] : []));
  const asked = { ...file, apps: file.apps.filter((app) => chosen.includes(appNameOf(app))) };

  return { appName: mainApp(asked, appsTouched(definitions, changed)), chosen, manifest: manifestWith(raw, chosen), ...(instruction ? { instruction } : {}) };
}

// The URL of each page, the one that opens first; none when there's only one.
export function pagesOf(manifest: string, appName: string, ctx: AppSession['ctx']): Array<{ name: string; url: string }> {
  const pages = (readAppFile(manifest).file?.apps ?? []).filter(isPage);
  if (pages.length < 2) return [];

  return pages
    .map((app) => ({ name: appNameOf(app), url: publicUrl(ctx.port[portOf(app)!]!, ctx) }))
    .sort((a, b) => Number(b.name === appName) - Number(a.name === appName));
}
