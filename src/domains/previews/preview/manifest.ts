import { fetchBase } from './fetch-base.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { bringsApps } from '@ui/app-file/read.js';
import { APP_MANIFEST_FILE, NO_MANIFEST, OLD_MANIFEST, storedManifest } from '@domains/runtime/manifest.js';
import { isOldFormat } from '@ui/app-file/read.js';
import type { AppSession } from '@domains/runtime/types.js';

// What has to be on the tailnet for the app to work from another machine:
// the page itself first, then the other apps of the file.
export function previewPorts(session: Pick<AppSession, 'app' | 'ctx' | 'baseUrl'>): number[] {
  return [...new Set([Number(new URL(session.baseUrl).port), ...session.app.box.ports.map((port) => session.ctx.port[port]!)])];
}

// Which manifest brings the preview up: the repo's (#1586), the PR's own when
// the PR changes it and otherwise its base's, or the one written in Ajustes.
// One of the format before never counts, nor one without apps.
export function chooseManifest(
  changedByPr: boolean,
  base: string | null,
  head: string | null,
  stored: string | null = null,
): { raw: string; from: 'pr' | 'base' | 'ronin' } | null {
  const written = (raw: string | null): raw is string => raw !== null && bringsApps(raw);
  if (changedByPr && written(head)) return { raw: head, from: 'pr' };
  if (written(base)) return { raw: base, from: 'base' };
  if (written(stored)) return { raw: stored, from: 'ronin' };

  return written(head) ? { raw: head, from: 'pr' } : null;
}

// From the shared repo, by commit, like every git ronin runs about the PR:
// never from the checkout, which the agent can write (#257).
export async function previewManifest(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<string> {
  const repo = activeRepo().productRepoPath;
  await fetchBase(pr.base);
  const stored = storedManifest(activeRepo())?.raw ?? null;
  const baseRef = `origin/${pr.base}`;
  const mergeBase = (await host().exec('git', ['merge-base', baseRef, pr.headSha], { cwd: repo })).stdout.trim();
  // Exit code 1 means there's a difference.
  const changedByPr = await host()
    .exec('git', ['diff', '--quiet', mergeBase, pr.headSha, '--', APP_MANIFEST_FILE], { cwd: repo })
    .then(
      () => false,
      () => true,
    );
  const show = (ref: string) =>
    host()
      .exec('git', ['show', `${ref}:${APP_MANIFEST_FILE}`], { cwd: repo, maxBuffer: 10 * 1024 * 1024 })
      .then(
        ({ stdout }) => stdout,
        () => null,
      );
  const base = await show(baseRef);
  const head = await show(pr.headSha);
  const chosen = chooseManifest(changedByPr, base, head, stored);
  if (!chosen) throw new Error([base, head, stored].some((raw) => raw !== null && isOldFormat(raw)) ? OLD_MANIFEST : NO_MANIFEST);

  log.info(`preview: ${APP_MANIFEST_FILE} ${{ pr: 'del pull request', base: `de ${pr.base}`, ronin: 'guardado en Ajustes' }[chosen.from]}`);
  return chosen.raw;
}

// The files that changed between two commits, as repo paths. A force-push
// still diffs fine as long as the old commit is still in the repo: it was
// the preview's own checkout.
export async function changedFiles(from: string, to: string): Promise<string[]> {
  const { stdout } = await host().exec('git', ['diff', '--name-only', from, to], { cwd: activeRepo().productRepoPath, maxBuffer: 10 * 1024 * 1024 });
  return stdout.split('\n').filter(Boolean);
}

// What the PR changes against its base (previewManifest already fetched it),
// to tell which app it's about. Nothing when it can't be compared: then the
// app has to be named.
export async function prFiles(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<string[]> {
  try {
    const mergeBase = (await host().exec('git', ['merge-base', `origin/${pr.base}`, pr.headSha], { cwd: activeRepo().productRepoPath })).stdout.trim();
    return await changedFiles(mergeBase, pr.headSha);
  } catch {
    return [];
  }
}

// `/preview backoffice un cliente con 40 catálogos`, `/preview tienda, panel`,
// `/preview un cliente con 40 catálogos` and `/preview` all work: the first
// words name the apps to bring up, with commas between them, only when the
// manifest has them. The rest, from the next line on too, is the instruction
// for the data.
export function resolvePreviewArgs(args: string | undefined, appNames: string[]): { names: string[]; instruction?: string } {
  // A name may have spaces: the longest that starts the text.
  const longest = [...appNames].sort((a, b) => b.length - a.length);
  const names: string[] = [];
  let left = (args ?? '').trim();
  for (let more = true; more;) {
    const name = longest.find((n) => left.toLowerCase().startsWith(n.toLowerCase()) && /^(\s|,|$)/.test(left.slice(n.length)));
    if (!name) break;

    if (!names.includes(name)) names.push(name);
    left = left.slice(name.length);
    more = /^ *, */.test(left);
    left = left.replace(/^ *, */, '');
  }
  const instruction = left.trim();

  return { names, ...(instruction ? { instruction } : {}) };
}
