import { chatCardOf } from '@platform/actions/catalog/chat.js';
import { getDb, type Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { getChatAction, leaveCard, moveChatAction, type ChatAction, type ChatActionCard } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { cardOf } from './card.js';
import { aimIssue, aimItem, aimPage, namedItem, namesItem, withNamed } from './delegate.js';
import { isFreeWrite, runFreeWrite } from './writes.js';
import { unsentChatChanges } from '@domains/review/companion/chat-changes.js';
import { ASKS_FOR_THEIRS, checkChatAction, failureOf, personOf, type Checked } from './check.js';
import { isAnalyze, runAnalyze } from './analyze.js';
import { isAskReview, runAskReview } from './ask-review.js';
import { isMark, runMark } from './mark.js';
import { isPublish, publishCard, runPublish } from './publish-findings.js';
import { isUndo, runUndo } from './undo.js';
import { isPrChange, prChangeCard, runPrChange } from './pr-change.js';
import { isPartChange, partChangeCard, runPartChange } from './part-change.js';
import { aimRequest, isRequestAct, requestCard, requestDone } from './request.js';
import { isPlanChange, planChangeCard, runPlanChange } from './plan-change.js';
import { isToolConnect, toolCard } from './tool-connect.js';
import { isVars, varsCard } from './vars.js';
import { readPreview } from './preview-read.js';
import { approveSpecCard, holdApproval, isApproveSpec } from './approve-spec.js';
import { runChatAction } from './execute.js';
import { isAdjust, runAdjust } from '@apps/api/dashboard/brief/adjust.js';
import { isTaskChange, runTaskChange } from '@apps/api/dashboard/brief/tasks/chat.js';
import { isPropose, runPropose } from '@apps/api/dashboard/brief/propose.js';
import { isReadAction, readFor } from './reads.js';
import { allPending, repliesText } from './replies.js';
import { checkIssuesAction, failedWith, isIssuesAction, issuesCard, madeOf, runWorkspaceAction } from './workspace.js';

// What the API does with what a session of the chat asked for (#1081, 3.3):
// it checks it for who wrote the message, refuses what the page doesn't
// offer them, and does the rest at once (#1334): what has a card keeps it,
// as the record of what was done in that person's name. Only what asks the
// person for something (the preview's variables, a tool's credential), new issues, which the
// person reads whole before they're made, and merging another person's pull
// request (#1667) wait on their card. Every
// step is conditional (store.ts): taken twice, by the notice and by the
// sweep, it happens once.

const NOT_A_CHAT_ACTION = 'Esa acción no es del chat.';

// tone: keep, an answer to the agent.
const NOTHING_TO_SEND = 'Esta conversación no tiene cambios sin enviar en el pull request: la respuesta puede salir ya, sin after.';

export const HELD_NOTE = 'Sale cuando se envíen los cambios, con su commit. Si se descartan, no sale.';

async function take(db: Db, asked: ChatAction, wake?: Wake, again = false): Promise<ChatAction | null> {
  const person = await personOf(asked.askedBy);
  // Deciding a person's request (#1467), and writing to them.
  if (isRequestAct(asked)) {
    // Named in the workspace's chat (#1500): from here on, that request's.
    const aimed = await aimRequest(db, asked, person);
    if (!aimed) return null;

    const made = 'why' in aimed ? aimed : await requestCard(aimed.row, person);
    if ('why' in made) return moveChatAction(db, asked.id, ['asking'], 'refused', { error: made.why });
    if (made.waits && !again) return leaveCard(db, asked.id, made.card, null);

    return atOnce(db, asked, (running) => requestDone(running, person, wake), { card: made.card });
  }
  // What it reads elsewhere stays in the conversation's repo.
  const onPage = isReadAction(asked.action) ? asked : await aimPage(db, asked, person);
  if (!onPage) return null;
  let row = onPage;

  // Another item or repository (#959): read with what the person sees, at once.
  if (isReadAction(row.action)) {
    const read = await readFor(person, row);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }

  // By an API's own paths (#1652): only a call, without a card.
  if (isFreeWrite(row)) return atOnce(db, row, own(runFreeWrite, person));

  const of = chatCardOf(row.name, row.action);
  if (!of) return moveChatAction(db, row.id, ['asking'], 'refused', { error: NOT_A_CHAT_ACTION });
  // A tool of the workspace (#1670): its card waits for an administrator, with its credential.
  if (isToolConnect(row)) {
    const asked = await toolCard(db, row, person);

    return 'why' in asked ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why }) : leaveCard(db, row.id, asked.card, null);
  }

  // The brief's proposed issues (#961): nothing is made, and each one is decided on its card.
  if (isPropose(row)) {
    const proposed = await runPropose(db, row, person);

    return 'why' in proposed
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: proposed.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, card: proposed.card, result: proposed.result });
  }

  // The person's own brief and tasks (#961); asked only how they are, without a card.
  if (isAdjust(row) || isTaskChange(row)) {
    const adjusted = await (isAdjust(row) ? runAdjust : runTaskChange)(db, row, person);

    return 'why' in adjusted
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: adjusted.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, ...adjusted });
  }

  // An issue the workspace's chat names, to delegate it, for its spec or its plan: from here on, that issue's.
  const aimed = namesItem(row) ? await aimItem(db, row, person) : await aimIssue(db, row, person);
  if (!aimed) return null;
  if ('why' in aimed) return moveChatAction(db, row.id, ['asking'], 'refused', { error: aimed.why });
  row = aimed.row;

  // The workspace's (#1083): Hoy's list, not an item's; and a new issue from an item's chat (#1086).
  if (isIssuesAction(row)) {
    const checked = await checkIssuesAction(row, person, db);
    if (!checked.ok) return moveChatAction(db, row.id, ['asking'], 'refused', { error: checked.why });
    // New issues wait for the person to read them whole, but on Volver a intentar: that click is theirs.
    const card = of.card ? await issuesCard(db, checked, madeOf(row.input.made)) : null;
    if (card && !again) return leaveCard(db, row.id, card, null);

    return atOnce(db, row, (running) => runWorkspaceAction(person, running, checked, wake), card ? { card } : {});
  }

  // A review asked of someone (#1146).
  if (isAskReview(row)) {
    const asked = await runAskReview(row, person);

    return 'why' in asked
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: asked.result });
  }

  // Analizar este PR (#1149): no button of the page offers it.
  if (isAnalyze(row)) {
    const analyzed = await runAnalyze(db, row, person);

    return 'why' in analyzed
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: analyzed.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: analyzed.result });
  }

  // What holds up an answer, marked on the code (#1149, part 5).
  if (isMark(row)) {
    const marked = await runMark(db, row, person);

    return 'why' in marked
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: marked.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: marked.result });
  }

  // The findings kept here, on the pull request's lines.
  if (isPublish(row)) {
    const ready = await publishCard(db, row, person);
    if ('why' in ready) return moveChatAction(db, row.id, ['asking'], 'refused', { error: ready.why });

    return atOnce(db, row, (running) => runPublish(db, running, person), { card: await withNamed(row, person, ready.card) });
  }

  // The last change not sent yet, undone (#1146).
  if (isUndo(row)) {
    const undone = await runUndo(db, row, person);

    return 'why' in undone
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: undone.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: undone.result });
  }

  // The variables its preview lacks (#1162): a card with a field for each.
  if (isVars(row)) {
    const asked = await varsCard(row, person);

    return 'why' in asked
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why })
      : leaveCard(db, row.id, await withNamed(row, person, asked.card), null);
  }

  // A change asked from a part that merged, made in the one in progress (#1209).
  if (isPartChange(row)) {
    const asked = await partChangeCard(row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });

    return atOnce(db, row, own(runPartChange, person), { card: asked.card });
  }

  // A change for another pull request (#1667): its own chat makes it.
  if (isPrChange(row)) {
    const asked = await prChangeCard(row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });

    return atOnce(db, row, own(runPrChange, person), { card: await withNamed(row, person, asked.card) });
  }

  // The parts of the work's plan (#1241), changed.
  if (isPlanChange(row)) {
    const asked = await planChangeCard(row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });

    return atOnce(db, row, own(runPlanChange, person), { card: asked.card, headSha: asked.mark });
  }

  // The spec's own session asks for it while it answers: done when that answer ends.
  if (isApproveSpec(row)) {
    const asked = await approveSpecCard(db, row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });
    const card = await withNamed(row, person, asked.card);
    if (asked.waits !== null) return holdApproval(db, row, card, asked.waits);

    return atOnce(db, row, (running) => runChatAction(person, running, { wake }), { card });
  }

  const checked = await checkChatAction(row, person);
  if (!checked.ok) return moveChatAction(db, row.id, ['asking'], 'refused', { error: checked.why });

  // An answer about what this conversation changed waits for it to be sent (#1080).
  if (checked.replies && row.input.after === 'send' && typeof row.input.commit !== 'string') return hold(db, row, checked);

  // Answers that all go into the person's pending review need no card: nothing goes out until they send it (#1080).
  const kept = of.card && !(checked.replies && allPending(checked.replies));
  const item = kept ? namedItem(row, checked.ctx.detail) : undefined;
  const card = kept
    ? await cardOf(db, row, {
        repo: row.repo,
        ref: checked.ctx.ref,
        pr: checked.pr,
        listed: checked.listed,
        ...(checked.replies ? { text: { label: 'Respuestas', value: repliesText(checked.replies.replies) } } : {}),
        ...(checked.comment ? { on: { issue: checked.comment.on === 'issue', number: checked.comment.number } } : {}),
        ...(item ? { item } : {}),
        ...(checked.runsWith ? { runsWith: checked.runsWith } : {}),
        ...(checked.listed.theirs && ASKS_FOR_THEIRS.has(row.action) ? { theirs: { author: checked.listed.theirs, headSha: checked.headSha } } : {}),
      })
    : undefined;
  // Another person's pull request (#1667): merged once who asked confirms whose
  // it is, with the commit it has now. On Volver a intentar, that click is theirs.
  if (card?.theirs && !again) return leaveCard(db, row.id, card, checked.headSha);

  // At once, with its card if it has one: what it did, and whole what went out in the person's name.
  return atOnce(
    db,
    row,
    async (running) => {
      const done = await runChatAction(person, running, { wake, ...(checked.app ? { app: checked.app } : {}) });
      if (row.name !== 'preview.up') return done;

      // What /api/read/preview says, once asked: on its way, or up already with its link.
      const read = await readPreview(db, person, row).catch(() => null);

      return read && 'result' in read ? { ...done, ...read.result } : done;
    },
    card ? { card, headSha: checked.headSha } : {},
  );
}

// Held, with a card without a button that says when it goes, and the
// changes it waits for: releaseHeld (held.ts) lets it go with the commit
// sent, or cancels it if they were discarded.
async function hold(db: Db, row: ChatAction, checked: Extract<Checked, { ok: true }>): Promise<ChatAction | null> {
  const pr = checked.pr;
  const changes = pr === undefined ? [] : await unsentChatChanges(db, row.conversationId, row.repo, pr);
  if (pr === undefined || !changes.length) return moveChatAction(db, row.id, ['asking'], 'refused', { error: NOTHING_TO_SEND });

  const card = await cardOf(db, row, {
    repo: row.repo,
    ref: checked.ctx.ref,
    pr,
    listed: checked.listed,
    text: { label: 'Respuestas', value: repliesText(checked.replies!.replies) },
  });

  return moveChatAction(db, row.id, ['asking'], 'held', { card: { ...card, notes: [HELD_NOTE] }, result: { pr, changes } });
}

// One that isn't in the page's list: what it checks as it runs, and why it couldn't be done.
const own = (run: typeof runPartChange, person: Person) => async (running: ChatAction) => {
  const made = await run(running, person);
  if ('why' in made) throw new DomainError(made.why, { status: 409 });

  return made.result;
};

// `kept`: its card, which stays in the conversation as what was done.
async function atOnce(
  db: Db,
  row: ChatAction,
  run: (running: ChatAction) => Promise<Record<string, unknown>>,
  kept: { card?: ChatActionCard; headSha?: string | null } = {},
): Promise<ChatAction | null> {
  const running = await moveChatAction(db, row.id, ['asking'], 'running', { decidedBy: row.askedBy, ...kept });
  if (!running) return null;
  try {
    return await moveChatAction(db, row.id, ['running'], 'done', { result: await run(running) });
  } catch (error) {
    return moveChatAction(db, row.id, ['running'], 'failed', failedWith(error, `${row.name} ${row.id}`));
  }
}

// Takes it if it's still `asking`: what it came to, or null when it wasn't there to take.
// `again`: asked with Volver a intentar, so what waits for a click is done at once.
export async function takeChatAction(id: string, { wake, again = false }: { wake?: Wake; again?: boolean } = {}): Promise<ChatAction | null> {
  const db = getDb();
  const row = await getChatAction(db, id);
  if (!row || row.status !== 'asking') return null;

  try {
    return await take(db, row, wake, again);
  } catch (error) {
    return moveChatAction(db, id, ['asking'], 'failed', { error: failureOf(error, `${row.name} ${row.id}`) });
  }
}
