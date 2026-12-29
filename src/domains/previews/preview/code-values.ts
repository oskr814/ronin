import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';

// The values only the code knows (#1586): a status or a type kept in a text
// column takes anything, and the database can't say which ones the app
// understands. Without them the agent makes up a likely one that inserts
// well and the app doesn't know. So it gets the enums the code declares, and
// the migrations of the PR.

const SOURCE = ['ts', 'js', 'mjs', 'py', 'rb', 'java', 'kt', 'cs', 'php', 'go', 'rs', 'prisma'];
// An enum of TypeScript, Java, C#, Kotlin, PHP, Rust or Prisma; Python's; Rails'.
const DECLARES =
  '(^|[[:space:]])enum[[:space:]]+(class[[:space:]]+)?[A-Z][A-Za-z0-9_]*|class[[:space:]]+[A-Za-z0-9_]+\\(.*(Enum|TextChoices|IntegerChoices)\\)|^[[:space:]]+enum[[:space:]]+:?[a-z_]+';
const SKIP = /(^|\/)(node_modules|vendor|dist|build|coverage|tests?|__tests__|spec|e2e)\/|\.(test|spec|d|gen|generated|min)\.[a-z]+$/;
const MIGRATION = /(^|\/)(migrations?|migrate)\//;

const FILE_MAX = 6_000;
export const CODE_MAX = 48_000;

const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath, maxBuffer: 32 * 1024 * 1024 })).stdout;

// Those of a file named for its enums whole, with what it says of them (a
// label, a prefix); of any other, only the declarations.
export function declarationsOf(path: string, text: string): string {
  if (/enum/i.test(path.split('/').pop()!) && text.length <= FILE_MAX) return text.trim();

  const lines = text.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/\benum\s+(class\s+)?:?\w+|\((?:.*\b)?(Enum|TextChoices|IntegerChoices)\)/.test(lines[i]!)) continue;

    const indent = lines[i]!.search(/\S/);
    const from = i;
    while (i + 1 < lines.length && i - from < 60 && (lines[i + 1]!.trim() === '' || lines[i + 1]!.search(/\S/) > indent)) i++;
    if (/^\s*[}\])]/.test(lines[i + 1] ?? '')) i++;
    kept.push(
      lines
        .slice(from, i + 1)
        .join('\n')
        .trimEnd(),
    );
  }

  return kept.join('\n');
}

// `sha`: the preview's commit; `changed`: the files of the PR. The ones of
// the PR go first, then the app's own (`appPath`), up to CODE_MAX in all.
export async function codeValues(sha: string, appPath: string, changed: string[]): Promise<string> {
  // git grep ends with 1 when nothing matches.
  const found = await git(['grep', '-lE', DECLARES, sha, '--', ...SOURCE.map((ext) => `*.${ext}`)]).catch(() => '');
  const app = appPath.replace(/^\.?\/+|\/+$/g, '');
  const rank = (path: string) => (changed.includes(path) ? 0 : /enum/i.test(path) ? 1 : app && path.startsWith(`${app}/`) ? 2 : 3);
  const enums = found
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(sha.length + 1))
    .filter((path) => !SKIP.test(path))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const migrations = changed.filter((path) => MIGRATION.test(path) && !SKIP.test(path));

  const parts: string[] = [];
  let size = 0;
  for (const path of [...migrations, ...enums]) {
    // One the PR deletes isn't there.
    const text = await git(['show', `${sha}:${path}`]).catch(() => '');
    const said = migrations.includes(path) ? text.trim().slice(0, FILE_MAX * 2) : declarationsOf(path, text);
    if (!said) continue;
    if (size + said.length > CODE_MAX) break;

    parts.push(`### ${path}\n${said}`);
    size += said.length;
  }

  return parts.join('\n\n');
}
