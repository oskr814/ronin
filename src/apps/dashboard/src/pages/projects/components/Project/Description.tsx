import { Glyph } from '@ui/components/Glyph.js';
import { stateWord } from '@apps/dashboard/src/lib/state-words.js';
import { Body } from '@apps/dashboard/src/pages/item/Doc.js';
import { projectRef } from '@apps/dashboard/src/lib/projects.js';
import type { ProjectPage } from './model.js';

// Its description, as its tracker has it, with the link to it there.
export function Description({ p }: { p: ProjectPage }) {
  return (
    <div className="page">
      <a className="other" href={p.url} target="_blank" rel="noopener">
        <span className="m">
          {projectRef(p)} en {p.trackerName} <Glyph name="out" />
        </span>
      </a>
      {p.state ? (
        <div className="meta">
          <span className="chip plain">{stateWord(p.state)}</span>
        </div>
      ) : null}
      <Body body={p.body} repo={p.repo} />
    </div>
  );
}
