import type { Doc, ItemPage } from '@apps/dashboard/src/pages/item/model.js';

// What the card of a pull request's review says (ReviewCard.tsx).

export type Reviewer = NonNullable<Doc['reviewers']>[number];
export type Tone = 'ok' | 'warn' | 'crit' | 'idle';
export type Icon = 'changes' | 'waiting' | 'done' | 'failed' | 'commented' | 'run';
interface Check {
  outcome: 'passed' | 'pending' | 'failed';
}
type Checks = Check[];

interface Said {
  tone: Tone;
  icon: Icon;
  text: string;
}

// On its PR's tab, while it's open. A spec's page tells of its parts, and an exploration has its own approval.
export function showsReviewCard(v: ItemPage): boolean {
  const d = v.detail?.data;

  return v.doc === 'pr' && d?.pr?.state === 'OPEN' && !v.exploration && !d.exploration;
}

export const CHECKED: Record<Check['outcome'], Said> = {
  passed: { tone: 'ok', icon: 'done', text: 'Pasó' },
  pending: { tone: 'warn', icon: 'waiting', text: 'Corriendo' },
  failed: { tone: 'crit', icon: 'failed', text: 'Falló' },
};

export const SAID: Record<Reviewer['state'], Said> = {
  changes: { tone: 'crit', icon: 'changes', text: 'Cambios solicitados' },
  waiting: { tone: 'warn', icon: 'waiting', text: 'Pendiente' },
  approved: { tone: 'ok', icon: 'done', text: 'Aprobó' },
  commented: { tone: 'idle', icon: 'commented', text: 'Comentó' },
};

function names(reviewers: Reviewer[]): string {
  const all = reviewers.map((r) => r.name);

  return all.length > 2 ? `${all[0]} y ${all.length - 1} más` : all.join(' y ');
}

// Where it stands, by what holds it back first. `me`: whoever looks at it;
// `approves`: they may approve it.
export function standingOf(doc: Doc, checks: Checks, { me, approves }: { me: string; approves: boolean }): Said {
  const reviewers = doc.reviewers ?? [];
  const of = (state: Reviewer['state']) => reviewers.filter((r) => r.state === state);
  const waiting = of('waiting');
  const failed = checks.filter((c) => c.outcome === 'failed').length;

  if (doc.mergeable === 'CONFLICTING') return { tone: 'crit', icon: 'failed', text: `Conflictos con ${doc.baseRefName ?? 'la base'}` };
  if (of('changes').length || (doc.reviewDecision === 'CHANGES_REQUESTED' && !waiting.length))
    return { tone: 'crit', icon: 'changes', text: 'Cambios solicitados' };
  if (failed) return { tone: 'crit', icon: 'failed', text: failed === 1 ? 'Un check falla' : `${failed} checks fallan` };

  const approved = doc.reviewDecision ? doc.reviewDecision === 'APPROVED' : of('approved').length > 0 && !waiting.length;
  if (approved)
    return checks.some((c) => c.outcome === 'pending')
      ? { tone: 'warn', icon: 'waiting', text: 'Aprobado, faltan los checks' }
      : { tone: 'ok', icon: 'done', text: 'Aprobado' };

  if (doc.isDraft) return { tone: 'idle', icon: 'waiting', text: 'En borrador' };

  const mine = waiting.some((r) => !r.team && r.name.toLowerCase() === me.toLowerCase());
  if (mine || (approves && !waiting.length)) return { tone: 'warn', icon: 'waiting', text: 'Pendiente tu review' };
  if (waiting.length) return { tone: 'warn', icon: 'waiting', text: `Esperando review de ${names(waiting)}` };

  return { tone: 'warn', icon: 'waiting', text: 'Falta la review de otra persona' };
}
