import { useState } from 'react';
import type { Item } from '../state.js';
import { S, trackerOfRepo } from '../state.js';
import { ItemRow } from './ItemRow.js';

// The repo's open issues on GitHub that aren't ronin's yet, under its work,
// where it only takes what's delegated: that's where the next one is chosen.
// A team's sidebar doesn't list them: there they're assigned, and searched.

// How many before asking for the rest.
const SHOWN = 5;

export const listsOpenIssues = () => S.snap?.install?.takes === 'delegated';

// With its issues in another tracker, GitHub's aren't work to delegate.
export function openIssuesOf(repo: string): Item[] {
  if (!listsOpenIssues() || S.q.trim() || S.filter || S.project || S.scope === 'cycle' || trackerOfRepo(repo)) return [];

  return S.snap!.items.filter((item) => item.repo === repo && item.kind === 'issue' && item.github === 'open' && !item.listed).sort(
    (a, b) => (b.number ?? 0) - (a.number ?? 0),
  );
}

export function OpenIssues({ items }: { items: Item[] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;

  // The one open on the page is always in sight.
  const shown = all ? items : items.filter((item, i) => i < SHOWN || item.id === S.sel);

  return (
    <>
      <div className="grp">
        <span>Sin delegar en GitHub</span>
        <span className="n">{items.length}</span>
      </div>
      {shown.map((item) => (
        <ItemRow key={item.id} item={item} hit={null} />
      ))}
      {items.length > SHOWN ? (
        <div className="grp-empty">
          <button className="btn-s" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Ver menos' : `Ver los ${items.length}`}
          </button>
        </div>
      ) : null}
    </>
  );
}
