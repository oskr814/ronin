import type { ReviewInput } from '@platform/integrations/contract/code-review.js';
import { FINDING_NAMES } from '@ui/components/conversation/ref-label.js';
import { details, fenced, inline, languageOf, neutralizeMentions, PROMPT_VERIFY_FIRST, sentence, SEVERITY_EMOJI } from '../render.js';
import type { FindingSeverity } from '../types.js';
import type { LineText } from './anchor.js';
import type { StoredFinding } from './types.js';

// The findings a person publishes on the change: one review with no text of
// its own and a comment on each one's line, so each is a thread that can be
// resolved. The text comes from what's kept, never from the agent, and it's
// always the same: gravity and title, what it is, why, what's suggested and
// a prompt for another agent.

export type ReviewComment = NonNullable<ReviewInput['comments']>[number];

const SEVERITY_NAME: Record<FindingSeverity, string> = { critical: 'Severidad alta', important: 'Severidad moderada', minor: 'Severidad baja' };

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Hidden: it tells which finding a comment is, when what was kept here doesn't.
const MARK = /<!-- ronin:finding v=3 id=([0-9a-f-]{36}) /g;

const markOf = (f: StoredFinding) => `<!-- ronin:finding v=3 id=${f.id} kind=${f.kind} -->`;

// The findings that are already a comment of the change, by their mark.
export const publishedIn = (bodies: string[]): Set<string> => new Set(bodies.flatMap((body) => [...body.matchAll(MARK)].map((m) => m[1]!)));

function promptOf(f: StoredFinding): string {
  const at = f.lineTo > f.lineFrom ? `líneas ${f.lineFrom} a ${f.lineTo}` : `línea ${f.lineFrom}`;
  const lines = [
    `Revisa y, si corresponde, corrige este hallazgo en \`${f.path}\` (${at}).`,
    '',
    sentence(f.title),
    neutralizeMentions(f.text),
    '',
    'Código actual:',
    fenced(neutralizeMentions(f.lineText), languageOf(f.path)),
  ];
  if (f.fix) lines.push('', `Sugerencia: ${neutralizeMentions(f.fix)}`);
  if (f.fixCode) lines.push('', 'Código sugerido:', fenced(neutralizeMentions(f.fixCode), languageOf(f.path)));
  lines.push('', PROMPT_VERIFY_FIRST);

  return lines.join('\n');
}

export function renderPublished(f: StoredFinding): string {
  const kind = capital(FINDING_NAMES[f.kind] ?? f.kind);
  const parts = [
    markOf(f),
    `### ${f.severity ? `${SEVERITY_EMOJI[f.severity]} ` : ''}${inline(f.title)}`,
    `**${f.severity ? `${kind} · ${SEVERITY_NAME[f.severity]}` : kind}**`,
    neutralizeMentions(f.text),
  ];
  if (f.fix) parts.push(`**Sugerencia:** ${neutralizeMentions(f.fix)}`);
  // Not a `suggestion` block: whether the code replaces exactly those lines isn't kept.
  if (f.fixCode) parts.push(fenced(neutralizeMentions(f.fixCode), languageOf(f.path)));
  if (f.kind === 'decision') parts.push('**Si es intencional:** resuelve el hilo.');
  parts.push(details('Prompt para agentes de IA', fenced(promptOf(f), 'markdown', 4)));

  return parts.join('\n\n');
}

// Its lines of the diff. One that isn't there makes the integration refuse
// the whole review: a range with a gap goes on its first line only.
export function commentOf(f: StoredFinding, lineText: LineText): ReviewComment {
  const side = f.side === 'old' ? 'base' : 'head';
  let whole = f.lineTo > f.lineFrom;
  for (let line = f.lineFrom; whole && line <= f.lineTo; line++) whole = lineText(f.path, f.side, line) !== null;

  return {
    path: f.path,
    lines: whole ? { side, startLine: f.lineFrom, line: f.lineTo } : { side, line: f.lineFrom },
    body: renderPublished(f),
  };
}

export interface ToPublish {
  // The gravest first, as the card lists them.
  send: StoredFinding[];
  // Left out: its line changed, so there's nowhere to put it.
  stale: number;
  // Left out: already on the change.
  already: number;
}

const SEVERITY_ORDER: Array<FindingSeverity | null> = ['critical', 'important', 'minor', null];

// Of the ones still to resolve, or of the ones asked for (`only`), what goes out now.
export function toPublish(findings: StoredFinding[], there: ReadonlySet<string>, only?: ReadonlySet<string>): ToPublish {
  const asked = findings.filter((f) => f.kind !== 'covered' && (f.status === 'open' || f.status === 'stale') && (!only || only.has(f.id)));
  const isThere = (f: StoredFinding) => f.publishedAt !== null || there.has(f.id);
  const left = asked.filter((f) => !isThere(f));

  return {
    send: left.filter((f) => f.status === 'open').sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)),
    stale: left.filter((f) => f.status === 'stale').length,
    already: asked.length - left.length,
  };
}
