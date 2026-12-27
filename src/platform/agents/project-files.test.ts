import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { removeProjectFiles } from './project-files.js';

const put = (dir: string, path: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), 'x');
};

it('takes out what an agent loads in every folder, and nothing else', async () => {
  // Arrange
  const dir = mkdtempSync(join(tmpdir(), 'ronin-project-files-'));
  const outside = mkdtempSync(join(tmpdir(), 'ronin-project-files-out-'));
  execFileSync('git', ['init', '--quiet', dir]);
  for (const path of ['CLAUDE.md', 'packages/a/CLAUDE.md', 'packages/a b/.claude/settings.json', '.claude/rules/x.md']) put(dir, path);
  for (const path of ['README.md', 'packages/a/MY-CLAUDE.md', '.git/CLAUDE.md']) put(dir, path);
  put(outside, 'CLAUDE.md');
  symlinkSync(outside, join(dir, 'link'));

  // Act
  await removeProjectFiles(dir, ['.claude', 'CLAUDE.md'], null);

  // Assert
  const left = (path: string) => existsSync(join(dir, path));
  expect(['CLAUDE.md', 'packages/a/CLAUDE.md', 'packages/a b/.claude', '.claude'].filter(left)).toEqual([]);
  expect(['README.md', 'packages/a/MY-CLAUDE.md', '.git/CLAUDE.md'].filter(left)).toHaveLength(3);
  expect(existsSync(join(outside, 'CLAUDE.md'))).toBe(true);
});
