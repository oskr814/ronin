export interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: string[];
}

// The paths as folders, folders first; one with a single folder inside goes with it: «src/apps».
export function foldersOf(paths: string[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], files: [] };
  const known = new Map<string, Folder>([['', root]]);
  const folder = (path: string): Folder => {
    const seen = known.get(path);
    if (seen) return seen;

    const cut = path.lastIndexOf('/');
    const made: Folder = { name: path.slice(cut + 1), path, folders: [], files: [] };
    known.set(path, made);
    folder(cut < 0 ? '' : path.slice(0, cut)).folders.push(made);

    return made;
  };
  for (const p of paths) folder(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '').files.push(p);

  const tidy = (f: Folder): Folder => {
    let one = f;
    while (one.path && !one.files.length && one.folders.length === 1) one = { ...one.folders[0]!, name: `${one.name}/${one.folders[0]!.name}` };

    return { ...one, folders: one.folders.map(tidy).sort((a, b) => a.name.localeCompare(b.name)), files: [...one.files].sort((a, b) => a.localeCompare(b)) };
  };

  return tidy(root);
}

// All the files in a folder, its subfolders' too, as the tree draws them.
export const pathsIn = (folder: Folder): string[] => [...folder.folders.flatMap(pathsIn), ...folder.files];

// The diffs go in the order of the tree, so that the next file in one is the
// next one in the other, and a whole folder is passed at once.
export function inFolderOrder<T extends { path: string }>(files: T[]): T[] {
  const place = new Map(pathsIn(foldersOf(files.map((f) => f.path))).map((path, i) => [path, i]));

  return [...files].sort((a, b) => place.get(a.path)! - place.get(b.path)!);
}
