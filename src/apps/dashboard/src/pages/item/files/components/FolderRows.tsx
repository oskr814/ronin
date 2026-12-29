import { Glyph } from '@ui/components/Glyph.js';
import type { ReactNode } from 'react';
import type { Folder } from '../folders.js';

// How far in a row goes, by how deep it is.
export const indent = (depth: number) => ({ paddingLeft: 8 + depth * 14 });

interface Props {
  root: Folder;
  isOpen(folder: Folder): boolean;
  toggle(folder: Folder, open: boolean): void;
  file(path: string, depth: number): ReactNode;
  // What a folded folder says of what it hides.
  folded(folder: Folder): ReactNode;
}

// The folders of a tree in Archivos, one inside another as in GitHub, each folded with a click.
export function FolderRows({ root, isOpen, toggle, file, folded }: Props) {
  const draw = (f: Folder, depth: number): ReactNode => (
    <>
      {f.folders.map((d) => {
        const on = isOpen(d);

        return (
          <div key={d.path}>
            <button type="button" className="rdir" style={indent(depth)} data-dir={d.path} aria-expanded={on} title={d.path} onClick={() => toggle(d, !on)}>
              <span className="chev" aria-hidden="true">
                <Glyph name="right" />
              </span>
              <span className="nm">{d.name}</span>
              {!on && folded(d)}
            </button>
            {on && draw(d, depth + 1)}
          </div>
        );
      })}
      {f.files.map((p) => file(p, depth))}
    </>
  );

  return draw(root, 0);
}

// How many files a folded folder hides, and a dot if something in them waits.
export function FoldedSum({ n, waits }: { n: number; waits?: boolean }) {
  return (
    <span className="rsum">
      {waits && <span className="rdot" title="Tiene algo sin resolver" />}
      <span title={n === 1 ? '1 archivo' : `${n} archivos`}>{n}</span>
    </span>
  );
}
