import type { Db } from '@platform/db/db.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import type { Term } from '@platform/integrations/registry/vocabulary.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { refIssue } from '@apps/api/dashboard/items/detail.js';
import type { ActionView, ItemRef } from '@apps/api/dashboard/items/types.js';
import { unreachedBy } from './mentions.js';

// What a card says (#1081, 3.4): what will be done, in the words of the
// item's integration, the page's own button, and whole what goes out on the
// person's behalf, since ronin wrote it.

const VERBS: Record<string, string> = {
  approve: 'Aprobar',
  'approve-spec': 'Aprobar el spec de',
  'retry-spec': 'Volver a intentar el spec de',
  'request-changes': 'Pedir cambios en',
  merge: 'Mergear',
  'close-pr': 'Cerrar',
  'to-draft': 'Volver a borrador',
  'to-ready': 'Pasar a listo para review',
  'reply-comment': 'Responder en',
  comment: 'Comentar en',
  // A blocked work taken up again without an answer (#1085).
  unblock: 'Retomar',
  'rerun-checks': 'Relanzar los checks fallidos de',
  // The rest of the page's buttons (#1146, 1).
  'resolve-conflicts': 'Resolver los conflictos de',
  'auto-merge-on': 'Activar el auto-merge de',
  'auto-merge-off': 'Desactivar el auto-merge de',
  'internal-review': 'Pedir la review interna de',
  'pause-work': 'Pausar',
  'cancel-run': 'Cancelar la corrida de',
  'resume-work': 'Reanudar',
  'finish-work': 'Cerrar como hecho',
  'discard-work': 'Descartar',
  'close-issue': 'Cerrar',
  spike: 'Investigar',
  prototype: 'Prototipar',
};

// The ones done to the issue, not to its change.
const ON_ISSUE = new Set([
  'assign',
  'unblock',
  'spec',
  'approve-spec',
  'retry-spec',
  'pause-work',
  'cancel-run',
  'resume-work',
  'finish-work',
  'discard-work',
  'close-issue',
  'spike',
  'prototype',
  'edit-issue',
]);

// The ones whose label already says all: it names what they act on.
const WHOLE = new Set(['retry-writes']);

const TEXTS: Record<string, { field: string; label: string }> = {
  'request-changes': { field: 'body', label: 'Qué hay que cambiar' },
  'close-pr': { field: 'reason', label: 'Motivo' },
  assign: { field: 'text', label: 'Contexto' },
  spec: { field: 'text', label: 'Por dónde empezar' },
  comment: { field: 'body', label: 'Comentario' },
  'pause-work': { field: 'reason', label: 'Motivo' },
  'cancel-run': { field: 'reason', label: 'Motivo' },
  'finish-work': { field: 'reason', label: 'Motivo' },
  'discard-work': { field: 'reason', label: 'Motivo' },
  'close-issue': { field: 'reason', label: 'Motivo' },
  spike: { field: 'text', label: 'Qué investigar' },
  prototype: { field: 'text', label: 'Qué mostrar' },
};

// What the button says when it isn't the page's: a comment is published as is (#959).
// The PR's, without « en #27»: the title already names it.
const BUTTONS: Record<string, string> = {
  comment: 'Publicar',
  'edit-pr': 'Guardar',
  'edit-issue': 'Guardar',
  'resolve-conflicts': 'Resolver conflictos',
  'auto-merge-on': 'Activar el auto-merge',
  'auto-merge-off': 'Desactivar el auto-merge',
  'internal-review': 'Pedir la review interna',
};

// Its new title, its new description, or both (#1198).
const EDITS = new Set(['edit-pr', 'edit-issue']);
const editedOf = ({ title, body }: Record<string, unknown>) => (title && body ? 'el título y la descripción' : title ? 'el título' : 'la descripción');

function editText({ title, body }: Record<string, unknown>): { label: string; value: string } {
  const label = title && body ? 'Título y descripción nuevos' : title ? 'Título nuevo' : 'Descripción nueva';

  return { label, value: [title, body].filter(Boolean).join('\n\n') };
}

// Convertir en spec a blocked issue (#1075), or Pedir un spec of one nobody took.
function verbOf(action: string, label: string, input: Record<string, unknown>): string {
  if (action === 'spec') return `${label} de`;

  return EDITS.has(action) ? `Cambiar ${editedOf(input)} de` : (VERBS[action] ?? label);
}

// «el pull request #27», «la incidencia ENG-12»: a tracker's key goes as it is.
export const named = (term: Term, n: number | string | undefined) =>
  `${term.article} ${term.one}${n === undefined ? '' : typeof n === 'string' ? ` ${n}` : ` ${term.prefix}${n}`}`;

const sentence = (words: string) =>
  words
    .replace(/\bde el\b/g, 'del')
    .replace(/\ba el\b/g, 'al')
    .replace(/^./, (c) => c.toUpperCase());

const THEIRS_AUTO_MERGE = 'Se mergea solo cuando esté aprobado y con los checks en verde.';

export interface CardOf {
  repo: string;
  ref: ItemRef;
  pr: number | undefined;
  listed: ActionView;
  // What it publishes, when it isn't one field of what ronin passed (the answers to comments).
  text?: { label: string; value: string };
  // What it's done on, when the action says which: a comment's issue or PR.
  on?: { issue: boolean; number: number };
  // The item, when it isn't the conversation's: an issue the workspace's chat names.
  item?: { id: string; title: string };
  // What a delegated work runs with, when they chose it (run-models.ts).
  runsWith?: string;
  // Another person's pull request (#1667): who opened it, and its commit.
  theirs?: { author: string; headSha: string | null };
}

export async function cardOf(
  db: Db,
  row: Pick<ChatAction, 'action' | 'input'>,
  { repo, ref, pr, listed, text, on, item, runsWith, theirs }: CardOf,
): Promise<ChatActionCard> {
  const words = (await repoVocabularies(db, [repo]))[repo];
  const issue = refIssue(ref) ?? listed.target ?? (ref.kind === 'work' ? ref.key : undefined);
  const onIssue = on ? on.issue : ON_ISSUE.has(row.action);
  const object = named(onIssue ? words.issue : words.change, on ? on.number : onIssue ? issue : (pr ?? listed.target));
  const asked = TEXTS[row.action];
  const value = asked ? row.input[asked.field] : undefined;
  // Another person's says whose it is and on which commit, before what it does.
  const commit = theirs?.headSha?.slice(0, 7);
  const notes = theirs
    ? [
        `${sentence(object)} es de ${theirs.author}.`,
        ...(commit ? [`Va con su último commit, ${commit}: si llega otro antes de confirmar, no se hace.`] : []),
        ...(row.action === 'merge' ? [listed.help] : [THEIRS_AUTO_MERGE]),
      ]
    : [listed.help];
  // Where it's worked, always when delegated or named in the workspace's chat: it may have several repositories.
  if (row.action === 'assign' || (row.action === 'spec' && item)) notes.unshift(`Se trabaja en ${repo}.`);
  // Delegated on another branch (#1040): which one it starts from.
  if (row.action === 'assign' && typeof row.input.base === 'string' && row.input.base) notes.push(`Parte de la rama ${row.input.base}.`);
  if (runsWith) notes.push(runsWith);
  // On another tracker the context is commented with the connection's account, not the person's.
  if (row.action === 'assign' && ref.kind === 'work' && row.input.text)
    notes.push('Al confirmar, el contexto queda también como comentario en el issue, con la cuenta de la conexión y a pedido tuyo.');
  // Closing a PR from the chat leaves its issue as it is (#1081, doubt 5).
  if (row.action === 'close-pr' && refIssue(ref) !== undefined)
    notes.push(sentence(`${named(words.issue, refIssue(ref))} sigue ${words.issue.article === 'la' ? 'abierta' : 'abierto'}.`));

  // Vincular (#1146, 1): which pull request, to which issue.
  const linked = row.action === 'link-pr' ? listed.prs?.find((p) => p.number === row.input.pr) : undefined;
  if (linked) notes.unshift(linked.title);

  const said = text ?? (EDITS.has(row.action) ? editText(row.input) : asked && typeof value === 'string' && value ? { label: asked.label, value } : undefined);
  const warnings = said ? await unreachedBy(repo, said.value) : [];

  return {
    title: linked
      ? sentence(`Vincular ${named(words.change, linked.number)} a ${named(words.issue, issue)}`)
      : WHOLE.has(row.action)
        ? listed.label
        : // «Convertir el issue #9 en spec», not «Convertir en spec el issue #9».
          row.action === 'spec' && listed.label === 'Convertir en spec'
          ? sentence(`Convertir ${object} en spec`)
          : sentence(`${verbOf(row.action, listed.label, row.input)} ${object}`),
    button: BUTTONS[row.action] ?? listed.label,
    ...(said ? { text: said } : {}),
    ...(warnings.length ? { warnings } : {}),
    notes: notes.filter(Boolean),
    ...(item ? { item } : {}),
    ...(theirs
      ? {
          theirs: {
            author: theirs.author,
            ref: `${words.change.prefix}${pr ?? listed.target ?? ''}`,
            ...(commit ? { commit } : {}),
          },
        }
      : {}),
  };
}
