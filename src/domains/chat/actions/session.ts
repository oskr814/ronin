import { resolve } from 'node:path';
import {
  CHAT_ACTION_NAMES,
  CHAT_ACTION_OF,
  chatActionsFor,
  GAP_NOTE,
  isChatAction,
  isRequestItem,
  isWorkspaceItem,
  NAMES_ITEM,
  PREVIEW_EXEC,
  PREVIEW_LOGS,
  PREVIEW_RESTART,
  type ChatActionName,
} from '@platform/actions/catalog/chat.js';
import { DASHBOARD_API } from '@platform/actions/catalog/chat/dashboard-api.js';
import { GITHUB, TOOL } from '@platform/actions/catalog/reads.js';
import { ActionRefused, type ActionName } from '@platform/actions/catalog.js';
import type { RunServices } from '@platform/actions/executors.js';
import { keepAction } from '@platform/actions/action-log.js';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ChatOffer } from '../types.js';
import { noteGap, type NewGap } from './gaps.js';
import type { PreviewExec, PreviewLogs, PreviewRestart } from './preview.js';
import { readGithubAs, readToolAs } from './github.js';
import { askChatAction, decidedSince, forgetResult, GITHUB_WRITE, RONIN_WRITE, type ChatAction, type ChatActionSpec } from './store.js';
import { itemFor, rowOf } from './row.js';
import { waitChatAction } from './wait.js';

// What a session of the chat asks for with `ronin-act` (#1081, 3.8): each
// call is a row in `chat_actions`, for the API to check against the page's
// list of who wrote the message and do at once (#1334). The session never
// does it itself, but for a command in the item's preview (preview.ts); the
// cards it waits on are the person's: the values a preview asks for, and the
// new issues they confirm. Its server lives as long as the session.

const ACTIONS_BIN_DIR = resolve('bin');

// The commands a session of the chat runs, both in bin/: its actions, and
// git only to read in its folder (#959, bin/ronin-git.mjs says what passes).
export const CHAT_COMMANDS = ['ronin-act', 'ronin-git'];

// tone: keep, an answer to the agent.
export const WAITING = 'Quedó una tarjeta que la persona confirma o completa. No está hecho: no digas que lo hiciste.';

// tone: keep, an answer to the agent.
export const HELD =
  'Las respuestas esperan a que la persona envíe los cambios: salen entonces, con el commit enviado, y si los descarta no salen. No están publicadas: no digas que respondiste.';

// tone: keep, an answer to the agent.
export const APPROVES_AFTER =
  'El spec se aprueba solo cuando termines esta respuesta. Todavía no está aprobado: di que se aprueba al terminar, y no cambies el spec salvo que te lo hayan pedido en el mismo mensaje.';

// tone: keep, an answer to the agent.
const NOTED = 'Anotado. No lo menciones en tu respuesta.';

// What the turn answers: the message, who wrote it, and what the page
// offered them when they sent it, each on its item (send.ts in the API).
export interface ChatAsked {
  messageN: number | null;
  by: string;
  offered: readonly ChatOffer[];
  // A spec's session (#1086): the issue's conversation the card goes to,
  // and ronin's answer in the spec that asks. `asked`: the person's message there.
  conversation?: string;
  spec?: ChatActionSpec & { asked: number };
  // The morning's brief (#961), which nobody is looking at: it only reads and proposes issues.
  brief?: true;
  // A turn in Cambiar (#1190): it may bring up the repository's services for its tests.
  change?: boolean;
}

// Who answers, as a gap keeps it (#1143): the agent, and the model it was asked for.
export interface ChatBy {
  agent: string;
  model: string | null;
}

export interface ChatActions {
  server: ActionsServer;
  // The agent's environment, to reach it with `ronin-act`.
  env: Record<string, string>;
  // At the start of each turn: what it answers, or null for nothing to ask.
  asking: (asked: ChatAsked | null) => void;
  // How each action ended when `ronin-act` answered it (#1334): the news of the next turn skips it.
  heard: ReadonlyMap<string, ChatAction['status']>;
}

export interface ChatActionsOptions {
  // The chat's; a spec's session has none of its own: each turn says which (ChatAsked).
  conversation?: string;
  repo: string;
  label: string;
  db?: Db;
  // The waits of wait.ts, shorter in the tests.
  wait?: { takeMs?: number; runMs?: number; pollMs?: number };
  fromRun?: (clientPort: number, serverPort: number, root: number) => boolean;
  // What was done at once, as a step of the answer under way.
  onDone?: (step: string) => void;
  // Read when a gap is kept: the chat's model may change between turns.
  by?: ChatBy;
  // Runs `app.exec` on the item's preview (preview.ts), in its repo's
  // context, or on the one it names (#1667). Without it, it's never allowed.
  execInPreview?: (asked: PreviewExec) => Promise<{ exitCode: number; output: string }>;
  // Reads what that preview printed (`preview.logs`, #1146), as above.
  logsOfPreview?: (asked: PreviewLogs) => Promise<{ log: string }>;
  // Starts that preview's app again (`preview.restart`, #1447), as above.
  restartPreview?: (asked: PreviewRestart) => Promise<object>;
  // The services of the repository's compose (#1190), for the tests of a
  // turn in Cambiar: only a chat in the branch's workshop has them.
  services?: RunServices;
}

// What a turn in Cambiar may use for its tests, as a run does (#1190).
const SERVICES: ActionName[] = ['services.up', 'services.run'];

// What the session does itself: the rest leaves its row in chat_actions.
const ITS_OWN = new Set<string>([...SERVICES, PREVIEW_EXEC, PREVIEW_RESTART]);

// What has no card is a step of the answer: what it did.
const DONE_STEPS: Record<string, string> = {
  'resolve-thread': 'Resolvió una conversación del código',
  'ask-review': 'Pidió la review',
  // Without a card: into the person's pending review (#1080).
  'reply-comment': 'Sumó las respuestas a tu revisión pendiente',
  // Its findings come later: ronin says how many when the analysis ends (#1149).
  'propose-issues': 'Propuso issues',
  analyze: 'Pidió el análisis del pull request',
  // Up, resumed, or its data adjusted when it was up already (#1073).
  preview: 'Pidió la preview',
  'preview-stop': 'Bajó la preview',
  // They go in later: a message says each (#1586).
  'preview-data': 'Pidió los datos de la preview',
  'undo-change': 'Pidió deshacer el último cambio',
  // With the person's answer (#1085): a card, without one, ends on its click.
  unblock: 'Anotó tu respuesta y retomó el trabajo',
  // Beyond its folder (#959), with what the person sees.
  'read.item': 'Leyó otro issue o pull request',
  [DASHBOARD_API]: 'Leyó datos del tablero',
};

const offers = (asked: ChatAsked, name: string) => {
  const id: string = (CHAT_ACTION_OF as Record<string, { action: string } | null>)[name]?.action ?? name;

  return asked.offered.some((o) => o.action === id);
};

// What it may ask for on an item it names (#1667), whatever its page offers.
// Not from a spec's session, which is its issue's alone; and a person's
// request is delegated only by deciding it (request.decide).
const ONLY_BY_REQUEST = new Set<string>(['work.delegate', 'work.spec']);

function namingOf(asked: ChatAsked): ChatActionName[] {
  if (asked.spec || asked.brief || !offers(asked, DASHBOARD_API)) return [];
  const onRequest = asked.offered.some((o) => o.action === 'request-decide' && isRequestItem(o.item));

  return CHAT_ACTION_NAMES.filter((name) => NAMES_ITEM.has(name) && !(onRequest && ONLY_BY_REQUEST.has(name)));
}

// tone: keep, answers to the agent.
const NO_ITEM = 'di en `item` cuál es: aquí no hay una página de la que tomarlo';
const NOT_UP = 'la preview de esta página no está arriba; la de otro pull request se nombra con `item`';

// tone: keep, an answer to the agent.
const ONLY_READS = 'mientras haces el resumen solo se lee: proponlo en el resumen, y la persona decide';

// What the agent hears: done, a card waiting, or why not.
function answerOf(action: ChatAction): Record<string, unknown> {
  switch (action.status) {
    case 'done':
      return { status: 'done', done: true, ...(action.result ?? {}) };
    case 'pending':
      return { status: 'waiting', done: false, message: WAITING };
    case 'held':
      // tone: keep, an answer to the agent.
      return { status: 'held', done: false, message: action.action === 'approve-spec' ? APPROVES_AFTER : HELD };
    case 'running':
      // tone: keep, an answer to the agent.
      return { status: 'running', done: false, message: 'Sigue en curso: no se sabe todavía si se hizo.' };
    default:
      // tone: keep, an answer to the agent.
      throw new ActionRefused(action.error ?? 'no se hizo');
  }
}

export async function startChatActions(opts: ChatActionsOptions): Promise<ChatActions> {
  const db = opts.db ?? getDb();
  const allowed: ActionName[] = [];
  let asked: ChatAsked | null = null;
  // What was refused in this turn: the same one tried again isn't another gap.
  let rejected = new Set<string>();
  const heard = new Map<string, ChatAction['status']>();

  // What was asked for and ronin couldn't do (#1143). One that can't be kept
  // is only logged: neither the agent nor the person can do anything about it.
  const keepGap = async (gap: Pick<NewGap, 'asked' | 'why' | 'would' | 'action'>): Promise<void> => {
    if (!asked) return;
    const { spec } = asked;

    await noteGap(db, {
      ...gap,
      repo: opts.repo,
      conversation: spec ? null : (opts.conversation ?? null),
      spec: spec?.session ?? null,
      messageN: spec ? spec.asked : asked.messageN,
      login: asked.by,
      agent: opts.by?.agent ?? null,
      model: opts.by?.model ?? null,
    }).catch((error: unknown) => log.error(`[${opts.label}] no se pudo guardar un pedido que ronin no pudo hacer`, error));
  };

  const server = await startActionsServer({
    scope: { threads: [], triggers: [], allowed, chat: true },
    label: opts.label,
    // tone: keep, an answer to the agent.
    checkout: () => Promise.reject(new ActionRefused('sin git: solo lo que ofrece la página')),
    ...(opts.fromRun ? { fromRun: opts.fromRun } : {}),
    onCall: (trace) => {
      if (!ITS_OWN.has(trace.name)) return;
      const { spec, conversation } = asked ?? {};
      void keepAction({ repo: opts.repo, source: 'chat', conversation: conversation ?? (spec ? undefined : opts.conversation), askedBy: asked?.by }, trace, db);
    },
    onNotAllowed: async (name) => {
      // Not something ronin can't do: its preview isn't up.
      if ((name === PREVIEW_EXEC && opts.execInPreview) || (name === PREVIEW_LOGS && opts.logsOfPreview) || (name === PREVIEW_RESTART && opts.restartPreview))
        return;
      if (rejected.has(name)) return;
      rejected.add(name);
      await keepGap({ asked: null, why: 'rejected', would: null, action: name });
    },
    execute: async (action) => {
      if (asked?.brief && (action.name === GITHUB || action.name === DASHBOARD_API) && action.input.method !== 'GET') throw new ActionRefused(ONLY_READS);

      // Its tests' services (#1190): only in a turn in Cambiar, which the scope already checked.
      if (action.name === 'services.up' || action.name === 'services.run') {
        // tone: keep, an answer to the agent.
        if (!opts.services || !asked?.change) throw new ActionRefused('los servicios solo se levantan en un turno de Cambiar');
        const done =
          action.name === 'services.up'
            ? { ports: await opts.services.up(action.input.services) }
            : await opts.services.run(action.input.service, action.input.command);
        log.info(`[${opts.label}] ${action.name} para ${asked.by}`);

        return { ...done };
      }

      // Allowed only in a turn whose person the page offered it (asking).
      const page = (name: string) => asked?.offered.find((o) => o.action === name)?.item;
      if (action.name === PREVIEW_EXEC) {
        const preview = action.input.item ?? page(PREVIEW_EXEC);
        if (!asked || !preview || !opts.execInPreview) throw new ActionRefused(NOT_UP);
        const done = await opts.execInPreview({ item: preview, by: asked.by, input: action.input });
        log.info(`[${opts.label}] corrió un comando en la preview de ${preview}, a pedido de ${asked.by} (código ${done.exitCode})`);

        return { ...done };
      }

      if (action.name === PREVIEW_LOGS) {
        const item = action.input.item ?? page(PREVIEW_LOGS);
        if (!asked || !item || !opts.logsOfPreview) throw new ActionRefused(NOT_UP);
        const read = await opts.logsOfPreview({ item, by: asked.by, input: action.input });
        opts.onDone?.('Leyó los logs de la preview');

        return { ...read };
      }

      if (action.name === PREVIEW_RESTART) {
        const item = action.input.item ?? page(PREVIEW_RESTART);
        if (!asked || !item || !opts.restartPreview) throw new ActionRefused(NOT_UP);
        const done = { ...(await opts.restartPreview({ item, by: asked.by, turn: asked.messageN })) } as Record<string, unknown>;
        if (done.status === 'up') opts.onDone?.('Reinició la preview');

        return done;
      }

      if (action.name === GITHUB && asked && action.input.method === 'GET') {
        const read = await readGithubAs(asked.by, action.input);
        opts.onDone?.('Leyó GitHub');

        return { ...read };
      }

      if (action.name === TOOL && asked) {
        const here = asked.offered.find((o) => o.action === DASHBOARD_API)?.item;
        const read = await readToolAs(asked.by, action.input, opts.repo, here && !isWorkspaceItem(here) ? here : null);
        if (action.input.tool) opts.onDone?.(`Consultó ${action.input.tool}`);

        return { ...read };
      }

      // tone: keep, an answer to the agent.
      if (!asked || !(isChatAction(action.name) || action.name === GITHUB)) throw new ActionRefused('nadie pidió nada en este turno');
      if (action.name === GAP_NOTE) {
        const { asked: request, why, would } = action.input;
        await keepGap({ asked: request, why, would: would ?? null, action: null });

        return { message: NOTED };
      }

      const { id, input, step: did } = rowOf(action);
      // tone: keep, an answer to the agent.
      if (did && asked.spec) throw new ActionRefused('desde el chat del spec no se escribe: se pide en el chat del issue');
      const item = itemFor(asked, action.name, id, input);
      // tone: keep, an answer to the agent.
      if (!item)
        throw new ActionRefused(
          NAMES_ITEM.has(action.name) && offers(asked, DASHBOARD_API) ? NO_ITEM : `la página no ofrece "${action.name}" a quien te escribió`,
        );
      const conversation = asked.conversation ?? opts.conversation;
      // tone: keep, an answer to the agent.
      if (!conversation) throw new ActionRefused('esta conversación no tiene dónde dejar la tarjeta');
      const row = await askChatAction(db, {
        conversationId: conversation,
        messageN: asked.messageN,
        repo: opts.repo,
        item,
        name: action.name,
        action: id,
        input,
        askedBy: asked.by,
        ...(asked.spec ? { spec: asked.spec } : {}),
      });
      log.info(`[${opts.label}] pidió ${action.name} para ${asked.by} (${row.id})`);

      const ended = await waitChatAction(db, row.id, opts.wait);
      const step = id === GITHUB_WRITE || id === RONIN_WRITE ? did : DONE_STEPS[id];
      if (ended.status === 'done' && step) opts.onDone?.(step);
      heard.set(ended.id, ended.status);
      // Read once: a copy of the dashboard's answer isn't a record of anything.
      if (id === DASHBOARD_API) await forgetResult(db, ended.id);

      return answerOf(ended);
    },
  });

  return {
    server,
    env: { PATH: `${ACTIONS_BIN_DIR}:${process.env.PATH ?? ''}`, RONIN_ACTIONS_URL: server.url, RONIN_ACTIONS_TOKEN: server.token },
    heard,
    asking: (next) => {
      asked = next;
      rejected = new Set();
      // The same array the scope has: only what the page offers who wrote it, and noting what ronin can't do.
      const ofPage = next ? chatActionsFor(next.offered.map((o) => o.action)).filter((name) => offers(next, name)) : [];
      const naming = next ? namingOf(next) : [];
      const offered = CHAT_ACTION_NAMES.filter((name) => ofPage.includes(name) || naming.includes(name));
      const onPreview: ActionName[] = next && opts.execInPreview && (offers(next, PREVIEW_EXEC) || naming.length) ? [PREVIEW_EXEC] : [];
      const services: ActionName[] = next?.change && opts.services ? SERVICES : [];
      // GitHub goes where reading the dashboard goes.
      const github: ActionName[] = offered.includes(DASHBOARD_API) ? [GITHUB, TOOL] : [];
      allowed.splice(0, allowed.length, ...offered, ...github, ...onPreview, ...services, ...(next ? [GAP_NOTE] : []));
    },
  };
}

// What a card made (#1083), for the agent to name it: «#12 (Cupones)». One
// that failed keeps what it made before (#959).
function madeOf(action: ChatAction): string {
  const created = Array.isArray(action.result?.created) ? (action.result.created as Array<{ ref?: string; title?: string }>) : [];

  return created.length ? `: ${created.map((c) => `${c.ref ?? ''} (${c.title ?? ''})`).join(', ')}` : '';
}

const ENDED: Partial<Record<ChatAction['status'], (a: ChatAction) => string>> = {
  done: (a) => (a.result?.from === 'page' ? `se hizo desde la página${a.decidedBy ? `, por ${a.decidedBy}` : ''}` : `se hizo${madeOf(a)}`),
  failed: (a) => {
    const made = madeOf(a);

    return `falló: ${a.error ?? 'sin motivo'}${made ? `. Antes de fallar se hizo${made}` : ''}`;
  },
  cancelled: (a) => (a.error ? `no se hizo: ${a.error}` : 'se canceló: no se hizo'),
  stale: (a) => `quedó sin efecto: ${a.error ?? 'ya no valía'}`,
  replaced: () => 'la reemplazó otra tarjeta',
};

// What the session hears on its next turn (#1081, 3.3): how the cards of
// the conversation ended since `since`, but for what `ronin-act` already
// told it (`heard`). A click doesn't spend a turn. A spec's session (#1086),
// only the cards it left.
export async function chatActionNews(
  db: Db,
  conversation: string,
  since: string,
  opts: { spec?: string; heard?: ReadonlyMap<string, ChatAction['status']> } = {},
): Promise<string[]> {
  return (await decidedSince(db, conversation, since, opts)).flatMap((action) => {
    const ended = opts.heard?.get(action.id) === action.status ? undefined : ENDED[action.status];

    // tone: keep, a line for the agent.
    return ended ? [`La tarjeta «${action.card?.title ?? action.name}» ${ended(action)}.`] : [];
  });
}
