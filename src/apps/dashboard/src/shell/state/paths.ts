import type { Whole } from './whole.js';
import { S } from './store.js';
import { itemById, trackerKeyOf } from './items.js';
import { requestOf } from './chat-item.js';

// ---------- the address of an item
// An issue or a PR at the same path as on GitHub: /<owner>/<repo>/issues/<n>
// or /<owner>/<repo>/pull/<n>. One whose kind isn't known yet goes as an
// issue, as GitHub does, until its detail says (readDetail). Another
// tracker's work (<workspace>/ENG-12) goes under its workspace:
// /<workspace>/pulls/ENG-12 once it has a PR, /<workspace>/issues/ENG-12 before.
export function itemPath(id: string) {
  // A person's request, as the chat names it (#1500).
  const request = requestOf(id);
  if (request) return `/pedidos/${request}`;

  const key = trackerKeyOf(id);
  if (key) {
    const item = itemById(id);
    const withPr = !!item && (!!item.pr || !!item.prs?.length || !!item.slices?.some((s) => s.prNumber));

    return `/${id.slice(0, id.indexOf('/'))}/${withPr ? 'pulls' : 'issues'}/${key}`;
  }

  const ref = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(id);
  if (!ref) return `/i/${encodeURIComponent(id)}`;
  return `/${ref[1]}/${itemById(id)?.kind === 'pr' ? 'pull' : 'issues'}/${ref[2]}`;
}

// Its path, with the tab chosen (?tab=) and the file shown whole in Archivos (whole.ts).
export function itemUrl(id: string, { doc, whole }: { doc?: string; whole?: Whole } = { doc: S.doc[id], whole: S.whole[id] }) {
  const query = new URLSearchParams();
  if (doc) query.set('tab', doc);
  if (doc === 'files' && whole) {
    query.set('file', whole.path);
    query.set('at', whole.sha);
    if (whole.line) query.set('line', String(whole.line));
  }
  const search = query.toString();
  return `${itemPath(id)}${search ? `?${search}` : ''}`;
}
