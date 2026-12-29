import { describe, expect, it } from 'vitest';
import { foldersOf, inFolderOrder, pathsIn } from './folders.js';

describe('foldersOf (#1146)', () => {
  it('puts the paths in their folders, by name', () => {
    const root = foldersOf(['src/b.ts', 'README.md', 'src/a.ts', 'docs/uso.md']);

    expect(root.files).toEqual(['README.md']);
    expect(root.folders.map((f) => [f.name, f.files])).toEqual([
      ['docs', ['docs/uso.md']],
      ['src', ['src/a.ts', 'src/b.ts']],
    ]);
  });

  it('joins a folder that only has another one inside', () => {
    const root = foldersOf(['src/apps/api/a.ts', 'src/apps/web/b.ts']);

    const [src] = root.folders;
    expect(src).toMatchObject({ name: 'src/apps', path: 'src/apps', files: [] });
    expect(src!.folders.map((f) => f.path)).toEqual(['src/apps/api', 'src/apps/web']);
  });
});

describe('the order of the diffs', () => {
  // A subfolder's file between two of its parent's, as the PR lists them.
  const files = ['README.md', 'src/a.ts', 'src/sub/b.ts', 'src/z.ts', 'docs/c.md'].map((path) => ({ path }));

  it('is the one of the tree, each folder with all it has inside', () => {
    const order = inFolderOrder(files).map((f) => f.path);

    expect(order).toEqual(['docs/c.md', 'src/sub/b.ts', 'src/a.ts', 'src/z.ts', 'README.md']);
  });

  it("counts a subfolder's files as its parent's", () => {
    const src = foldersOf(files.map((f) => f.path)).folders.find((f) => f.path === 'src')!;

    expect(pathsIn(src)).toEqual(['src/sub/b.ts', 'src/a.ts', 'src/z.ts']);
  });
});
