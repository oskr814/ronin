import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { showFinding } from '@apps/dashboard/src/pages/item/files/findings/chat.js';

// The findings a card published, one per row: its kind's color, its title and
// where it is. A click goes to it in Archivos.

const base = (path: string) => path.split('/').at(-1) ?? path;

export function FindingRows({ findings, item }: { findings: NonNullable<ChatActionView['findings']>; item: string | null }) {
  return (
    <ul className="cv-finds">
      {findings.map((f) => (
        <li key={f.id}>
          <button type="button" className={`fxk-${f.kind}`} title={`${f.path}:${f.line}`} disabled={!item} onClick={() => item && showFinding(item, f.id)}>
            <i aria-hidden="true" />
            <span className="t">{f.title}</span>
            <span className="mono">
              {base(f.path)}:{f.line}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
