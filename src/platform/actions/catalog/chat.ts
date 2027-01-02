import { z } from 'zod';
import { TITLE_MAX, TITLE_TOO_LONG } from '@platform/titles.js';
import { hasMention } from '../mention.js';
import { DASHBOARD_API_ACTION_OF, DASHBOARD_API_ACTIONS } from './chat/dashboard-api.js';
import { isItemAct, ITEM_ACT, ITEM_ACT_ACTIONS, ITEM_ACT_IDS, itemActCard, type ItemActId } from './chat/item-act.js';
import { isWriteAction, WRITE_CARDS, type WriteActionId } from './chat/dashboard-writes.js';
import { agreed, anyItem, app, gapLine, published, readRef, repoName, text } from './chat/fields.js';
import { FINDING_CHAT_ACTION_OF, FINDING_CHAT_ACTIONS } from './chat/findings.js';
import { delegateRun } from './chat/models.js';
import { PAGE_CHAT_ACTION_OF, PAGE_CHAT_ACTIONS } from './chat/page.js';
import { PLAN_CHAT_ACTION_OF, PLAN_CHAT_ACTIONS } from './chat/plan.js';
import { PREVIEW_READ_ACTION_OF, PREVIEW_READ_ACTIONS } from './chat/preview.js';
import { REQUEST_CHAT_ACTION_OF, REQUEST_CHAT_ACTIONS } from './chat/requests.js';
import { BRIEF_CHAT_ACTION_OF, BRIEF_CHAT_ACTIONS } from './chat/briefs.js';
import { TOOL_CHAT_ACTION_OF, TOOL_CHAT_ACTIONS } from './chat/tools.js';

// What ronin may ask for from the chat (#1081): the same as the buttons of
// the item's page, never more. A session asks with `ronin-act`; the API
// checks it against the page's list, for who wrote the message, and does it
// at once; with `card: true` it leaves a card, the record of what was done in
// that person's name (#1334). New issues wait on theirs for that person to confirm.
// The agent never names the repo, the PR, the person or the commit: they
// come from the conversation and the message it answers. Each schema is
// strict, so one that does is refused.

export { isItemAct, ITEM_ACT } from './chat/item-act.js';
export { isTrackerKey } from './chat/fields.js';
export { isRequestItem } from './chat/requests.js';

export const CHAT_ACTIONS = {
  'pr.approve': {
    summary: 'Pide aprobar un pull request, como el botón Aprobar de su página. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ item: anyItem }).strict(),
  },
  'pr.merge': {
    summary:
      'Pide mergear un pull request, si su página ofrece Mergear (está listo). Se hace en el momento y queda una tarjeta con lo que se hizo; el que abrió otra persona espera en su tarjeta a que quien te escribe lo confirme.',
    input: z.object({ item: anyItem }).strict(),
  },
  'comment.reply': {
    summary:
      'Responde comentarios del pull request que la persona sumó al chat, a su nombre: con su revisión pendiente, las respuestas a una conversación del código van a esa revisión; si no, se publican en el momento y queda una tarjeta con el texto entero. Un comentario general o el texto de una review se responde con un comentario nuevo que lo cita. Con `after: "send"`, espera a que se envíen los cambios de la conversación y sale con el commit.',
    input: z
      .object({
        item: anyItem,
        replies: z
          .array(
            z
              .object({
                comment: z.string().trim().min(1).max(200).describe('El id del comentario, como lo da el mensaje'),
                text: published.describe('La respuesta, en Markdown: sale a nombre de la persona'),
                change: z
                  .literal(true)
                  .optional()
                  .describe(
                    'Con `after: "send"`, true en la respuesta que cuenta lo que cambiaste: solo esa lleva el commit. Sin ninguna marcada, lo llevan todas',
                  ),
              })
              .strict(),
          )
          .min(1)
          .max(20)
          .describe('Todas las respuestas juntas: en un solo pedido'),
        after: z
          .literal('send')
          .optional()
          .describe(
            'Con "send", las respuestas esperan a que se envíen los cambios sin enviar de esta conversación y salen con el commit enviado; si se descartan, no salen. Para responder lo que cambiaste en este turno.',
          ),
      })
      .strict(),
  },
  // Findings on the code (#1149, part 3): no button, only the chat asks for them.
  'pr.analyze': {
    summary:
      'Pide a ronin analizar el pull request: lee el diff y deja hasta 8 hallazgos subrayados en sus líneas, en Archivos. Con `focus`, en qué fijarse sobre todo, con las palabras de la persona. Con `new`, solo lo que llegó después del último análisis. Se pide en el momento y tarda unos minutos: al terminar, ronin dice en esta conversación cuántos dejó. Responde en una línea que empezó, sin adelantar hallazgos.',
    input: z
      .object({
        item: anyItem,
        focus: z.string().trim().min(1).max(300).optional().describe('En qué fijarse sobre todo, si la persona lo dijo («las validaciones de fechas»)'),
        new: z
          .boolean()
          .optional()
          .describe('Solo los commits que llegaron después del último análisis («analiza lo nuevo»): cierra los hallazgos que arreglaron y agrega los nuevos'),
      })
      .strict(),
  },
  // Questions that mark the code (#1149, part 5): what holds up the answer, underlined in Archivos.
  'pr.mark': {
    summary:
      'Al responder una pregunta sobre el código del pull request («¿quién puede aplicar un cupón?», un caso hipotético), marca en el diff de Archivos las líneas que sostienen tu respuesta: `covered` (abordado) donde el código cubre lo preguntado, o un hallazgo (`bug`, `risk`, `behavior`, `decision`, `assumption`, `shortcut`) si la respuesta descubre un hueco. Cada marca sobre líneas del diff, con los números de después, el trozo exacto de la primera en `snippet` y una frase. Hasta 8. Un hallazgo que ya está en esa línea no se repite: la marca lo señala. Si nada del diff responde la pregunta, no marques nada y dilo. Las marcas aparecen como enlaces bajo tu respuesta: no repitas la lista de líneas.',
    input: z
      .object({
        marks: z
          .array(
            z
              .object({
                path: z.string().min(1).max(500).describe('La ruta exacta, como en el diff'),
                from: z.number().int().positive().describe('La primera línea, con el número de después'),
                to: z.number().int().positive().optional(),
                old: z.boolean().optional().describe('Sobre una línea borrada: los números de antes'),
                snippet: z.string().max(300).optional().describe('El trozo exacto de la línea `from` del que habla; sin él, la línea entera'),
                kind: z.enum(['covered', 'bug', 'risk', 'behavior', 'decision', 'assumption', 'shortcut']),
                title: z.string().min(1).max(120),
                text: z.string().min(1).max(600),
              })
              .strict(),
          )
          .min(1)
          .max(8),
      })
      .strict(),
  },
  'preview.up': {
    summary:
      'Levanta la preview del pull request, como Levantar una preview, o reanuda la pausada. Con `text`, los datos que se preparan además de los pasos de prueba. Si ya está arriba, `text` ajusta los datos que tiene, y con `fresh` se levanta de cero. Se hace en el momento.',
    input: z
      .object({
        item: anyItem,
        app: app.optional(),
        fresh: z.boolean().optional().describe('Levantarla de cero, con una base nueva: solo si la persona lo pide, porque se pierden los datos que tiene'),
        text: text.optional().describe('Qué datos preparar, además de los pasos de prueba: usuarios, pedidos, el estado que hace falta para probar'),
      })
      .strict(),
  },
  // From a part that merged, or the spec, to the part in progress (#1209): no button of the page.
  'part.change': {
    summary:
      'En el chat de un spec con partes, cuando quien te escribe pide un cambio desde una parte ya mergeada o desde el spec: propone hacerlo en la parte en curso, si tiene que ver con ella. Se pide en el momento en la conversación de esa parte, con su rama, y queda una tarjeta con lo que se pidió. Nunca para una pregunta.',
    input: z
      .object({
        text: text.describe('Qué hay que cambiar, completo, para quien lo haga sin haber leído esto: se pide a nombre de la persona'),
        why: z.string().trim().min(1).max(200).describe('Por qué va en esa parte, en una línea'),
      })
      .strict(),
  },
  ...FINDING_CHAT_ACTIONS,
  ...PLAN_CHAT_ACTIONS,
  ...PREVIEW_READ_ACTIONS,
  'preview.vars': {
    summary:
      'Pide las variables de entorno que le faltan a la preview del pull request, solo por su nombre. Queda una tarjeta con un campo enmascarado para cada una: la persona escribe ahí los valores, que van directo a la preview. Nunca los ves, y no los pidas en un mensaje.',
    input: z
      .object({
        item: anyItem,
        names: z
          .array(
            z
              .string()
              .trim()
              .regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, { message: 'solo el nombre de la variable, sin su valor' }),
          )
          .min(1)
          .max(20)
          .describe('Los nombres, como los lee la aplicación (STRIPE_API_KEY): sin valores'),
      })
      .strict(),
  },
  'work.delegate': {
    summary:
      'Pide delegarle a ronin un issue que ya existe, con un contexto opcional, como Delegar en su página: el de esta conversación o el que nombra `item`. Con `repo`, se trabaja en ese repositorio del workspace. Con `base`, parte de esa rama, como al elegirla en Delegar a ronin. Con `run`, corre con ese agente y nivel, o modelo. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z
      .object({
        item: readRef
          .optional()
          .describe('El issue, si no es el de esta conversación: la clave de Jira o Linear (PROJ-12) o dueño/nombre#27. En el chat del workspace va siempre'),
        repo: repoName.optional().describe('Dónde se trabaja un issue de Jira o Linear (dueño/nombre): va si el workspace tiene varios repositorios'),
        text: agreed.optional(),
        base: z
          .string()
          .trim()
          .regex(/^[\w./-]{1,200}$/, { message: 'el nombre de una rama, sin espacios' })
          .optional()
          .describe('La rama de la que parte el trabajo, si la persona la nombró («sobre la rama release/2.3»); sin ella, la rama principal'),
        run: delegateRun.optional(),
      })
      .strict(),
  },
  'spec.approve': {
    summary: 'Pide aprobar el spec del issue: queda fijo y empiezan sus partes. Se hace cuando termina la respuesta en curso y queda una tarjeta.',
    input: z.object({ item: anyItem }).strict(),
  },
  // A blocked work (#1085): what the page offers to take it up again.
  'work.answer': {
    summary:
      'Destraba el trabajo bloqueado con la respuesta que la persona te dio en su mensaje, como Destrabar: queda en ronin y la corrida que lo retoma la lee. Se hace en el momento.',
    input: z
      .object({
        item: anyItem,
        answer: text.describe(
          'Su respuesta, tal como la dio, junto a cada pregunta que responde: «Respuestas a las preguntas del issue:», y cada una como «1. <pregunta>» y «   Respuesta: <respuesta>»',
        ),
      })
      .strict(),
  },
  // A change to the code of a pull request that isn't this conversation's (#1667): its own chat makes it.
  'pr.change': {
    summary:
      'Pide un cambio en el código de un pull request que no es el de esta conversación: el pedido pasa a su chat, en Cambiar, a nombre de quien te escribe, y se hace ahí. Queda una tarjeta con el enlace. En el de esta conversación el código se cambia aquí, en Cambiar.',
    input: z
      .object({
        item: readRef,
        text: z.string().trim().min(1).max(4000).describe('Qué cambiar, completo: quien lo hace no lee esta conversación'),
      })
      .strict(),
  },
  ...PAGE_CHAT_ACTIONS,
  // The page's buttons that take nothing, or only a reason (#1652).
  ...ITEM_ACT_ACTIONS,
  // The workspace's chat (#1083): Hoy's page offers these, not an item's.
  // Nuevo issue is also the «+» of every page: an item's chat asks for it
  // in its repo, and it says where it comes from (#1086).
  'issues.create': {
    summary:
      'Pide crear issues nuevos, como Nuevo issue, todos en una tarjeta («Crear 3 issues») que la persona confirma: se crean a su nombre. Es lo único del chat que espera su confirmación. Con spec, al crearlo ronin empieza su spec; con spike, lo investiga en solo lectura y agrega una sección de contexto al issue. Spec y spike no van juntos.',
    input: z
      .object({
        issues: z
          .array(
            z
              .object({
                title: z
                  .string()
                  .trim()
                  .min(1)
                  .max(TITLE_MAX, TITLE_TOO_LONG)
                  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' })
                  .describe('El título del issue'),
                body: text.describe('La descripción, en Markdown: sale a nombre de la persona'),
                repo: z
                  .string()
                  .trim()
                  .min(1)
                  .max(200)
                  .optional()
                  .describe('owner/repo: obligatorio si el workspace tiene más de un repositorio; en el chat de un ítem, el suyo'),
                spec: z.boolean().optional().describe('true: al crearlo, ronin empieza su spec'),
                spike: z.boolean().optional().describe('true: al crearlo, ronin lo investiga en solo lectura (spike); no va con spec'),
                app: app.optional(),
                start: text
                  .optional()
                  .describe(
                    'Con spec: su primer mensaje, lo que salió de la entrevista, a nombre de la persona. Con spike: qué investigar, si la persona lo dijo',
                  ),
                type: z
                  .string()
                  .trim()
                  .min(1)
                  .max(60)
                  .optional()
                  .describe('Solo si la persona lo dice: el tipo del tracker (en Jira: Tarea, Historia, Error…), por su nombre; sin él, el tipo por defecto'),
              })
              .strict(),
          )
          .min(1)
          .max(5)
          .describe('Todos los issues juntos: en un solo pedido'),
      })
      .strict(),
  },
  // Reading another item or repository (#959): what the person sees in ronin, nothing more.
  'read.item': {
    summary:
      'Lee otro issue o pull request, de este repositorio o de otro que la persona ve en ronin: su título, estado, texto y comentarios, y de un pull request sus ramas, reviews, conversaciones del código y archivos. Con una clave (PROJ-12), un issue de Jira o Linear del workspace: su título, estado, asignado, descripción y comentarios, y sus hijos (los de un epic, los sub-issues). Solo lee. Se hace en el momento.',
    input: z.object({ item: readRef }).strict(),
  },
  ...REQUEST_CHAT_ACTIONS,
  ...TOOL_CHAT_ACTIONS,
  ...BRIEF_CHAT_ACTIONS,
  ...DASHBOARD_API_ACTIONS,
  // What ronin couldn't do (#1143): kept in `chat_gaps` by the session
  // itself. No card, no step, and no page offers it.
  'gap.note': {
    summary: 'Anota, para el equipo de ronin, algo que la persona pidió y no puedes hacer. No deja tarjeta y la persona no lo ve: no lo menciones.',
    input: z
      .object({
        asked: gapLine.describe('Lo que se pidió, en una línea y con las palabras de la persona'),
        why: z
          .enum(['no-action', 'scope', 'failed'])
          .describe(
            '"no-action": no tienes cómo hacerlo; "scope": está fuera de lo que ves o alcanzas (otro repositorio, otra herramienta, un sistema externo); "failed": lo intentaste y no salió',
          ),
        would: gapLine.optional().describe('Qué te haría falta para poder, en una línea'),
      })
      .strict(),
  },
} as const;

// When it notes one, for the prompt of each chat with `ronin-act`.
export const GAP_RULE =
  'Cada vez que le digas a la persona que no puedes hacer algo que pidió, anótalo antes con `ronin-act gap.note`, una vez por pedido; no lo menciones. No anotes lo que se puede en otro modo del chat o con la preview arriba, lo que la persona no puede por sus permisos, ni lo que propones y la persona rechaza.';

export type ChatActionName = keyof typeof CHAT_ACTIONS;

// The id of each one in the item's list (items/types.ts's ActionId), and
// whether it leaves a card; null, it only reads.
export const CHAT_ACTION_OF = {
  'pr.approve': { action: 'approve', card: true },
  'pr.merge': { action: 'merge', card: true },
  'comment.reply': { action: 'reply-comment', card: true }, // none when all go to their pending review (chat/actions/take.ts)
  // Offered to the chat only (apps/api/dashboard/chat/offered.ts): no button of the page (#1149).
  'pr.analyze': { action: 'analyze', card: false },
  'pr.mark': { action: 'mark', card: false },
  'preview.up': { action: 'preview', card: false },
  'part.change': { action: 'part-change', card: true },
  ...FINDING_CHAT_ACTION_OF,
  ...PLAN_CHAT_ACTION_OF,
  ...PREVIEW_READ_ACTION_OF,
  // Offered to the chat only, like pr.analyze: the page has its own form (#1162).
  'preview.vars': { action: 'preview-vars', card: true },
  'work.delegate': { action: 'assign', card: true },
  'spec.approve': { action: 'approve-spec', card: true },
  // Destrabar with the person's answer (#1085), at once, as the questions'
  // box does; without one, to try again, item.act with a card.
  'work.answer': { action: 'unblock', card: false },
  'pr.change': { action: 'pr-change', card: true },
  ...PAGE_CHAT_ACTION_OF,
  // Which one, its input says (chatWrite).
  [ITEM_ACT]: null,
  // The workspace's list (chat/workspace.ts); work.delegate, work.spec, retry-spec and the plan's are there too, with their item (chat/actions/delegate.ts).
  'issues.create': { action: 'new-issue', card: true },
  // Reads of what the person sees (#959): no button of the page.
  'read.item': null,
  ...REQUEST_CHAT_ACTION_OF,
  // No button of the page: the workspace's tools, in Ajustes, have their own form.
  ...TOOL_CHAT_ACTION_OF,
  // Only in the conversation of a person's brief (#961).
  ...BRIEF_CHAT_ACTION_OF,
  ...DASHBOARD_API_ACTION_OF,
  // The session keeps it (chat/actions/gaps.ts): the API never sees it.
  'gap.note': null,
} as const satisfies Record<ChatActionName, { action: string; card: boolean } | null>;

// The page's ids the chat may ask for: items/types.ts's ActionId, or the
// workspace's list's, must have each (chat-subset.test.ts).
export type ChatActionId = NonNullable<(typeof CHAT_ACTION_OF)[ChatActionName]>['action'] | ItemActId | WriteActionId;

// All of them: what the API reads of the page's list for the chat (offered.ts).
export const CHAT_ACTION_IDS: ReadonlySet<string> = new Set([
  ...Object.values(CHAT_ACTION_OF).flatMap((of) => of?.action ?? []),
  ...ITEM_ACT_IDS,
  ...Object.keys(WRITE_CARDS),
]);

// Whether an action of the page the chat asked for leaves a card, or null
// when it isn't one of the chat's. A card left before by an action that is
// now in item.act or in the API's writes goes on by its id.
export function chatCardOf(name: string, action: string): { card: boolean } | null {
  const of = isChatAction(name) ? CHAT_ACTION_OF[name] : null;
  if (of) return of.action === action ? { card: of.card } : null;
  if (isItemAct(action)) return { card: itemActCard(action) };

  return isWriteAction(action) ? { card: WRITE_CARDS[action] } : null;
}

// What Hoy's page offers in the workspace's chat (#1083), and delegating an
// issue that exists, or asking for its spec, checked against that issue's own
// list; deciding a person's request (#1500), checked as in its own chat; the
// parts of a plan (#1608), as in its spec's; and, for an administrator,
// connecting a tool (#1670). In the brief's conversation (#961), proposing issues; and
// anywhere, adjusting the person's own.
export const WORKSPACE_ACTION_IDS = [
  'new-issue',
  'assign',
  'spec',
  'retry-spec',
  'request-decide',
  'plan-change',
  'tool-connect',
  'propose-issues',
  'brief-adjust',
  'task-change',
] as const;

export type WorkspaceActionId = (typeof WORKSPACE_ACTION_IDS)[number];

// The item a workspace's row acts on: the workspace, not an item of it.
export const WORKSPACE_ITEM = 'workspace:';

export const isWorkspaceItem = (item: string) => item.startsWith(WORKSPACE_ITEM);

export const CHAT_ACTION_NAMES = Object.keys(CHAT_ACTIONS) as ChatActionName[];

// In every turn that answers someone, whatever the page offers: the session adds it.
export const GAP_NOTE = 'gap.note' as const satisfies ChatActionName;

// Not one of CHAT_ACTIONS but the runs' own (catalog.ts): a command in the
// stack of the item's preview. No button of the page: an item's chat gets it
// while that preview is up (apps/api/dashboard/chat/offered.ts), and the
// session runs it (domains/chat/actions/preview.ts).
export const PREVIEW_EXEC = 'app.exec';

// What that stack printed (#1146): offered and run as PREVIEW_EXEC.
export const PREVIEW_LOGS = 'preview.logs' as const satisfies ChatActionName;

// Its app started again (#1447): offered and run as PREVIEW_EXEC.
export const PREVIEW_RESTART = 'preview.restart' as const satisfies ChatActionName;

// What only reads, and no button of the page offers: always there (read.*, ronin).
export const CHAT_READS = CHAT_ACTION_NAMES.filter(
  (name) => CHAT_ACTION_OF[name] === null && name !== GAP_NOTE && name !== PREVIEW_RESTART && name !== ITEM_ACT,
);

export function isChatAction(name: string): name is ChatActionName {
  return Object.hasOwn(CHAT_ACTIONS, name);
}

// The ones that may name another item with `item` (#1667): any chat has them,
// whatever its page offers, and the API checks them against that item's own list.
export const NAMES_ITEM: ReadonlySet<string> = new Set<ChatActionName>([
  'pr.approve',
  'pr.merge',
  'pr.change',
  'pr.analyze',
  'comment.reply',
  'findings.publish',
  'preview.up',
  'preview.vars',
  'preview.data',
  'preview.logs',
  'preview.restart',
  'spec.approve',
  'work.answer',
  'work.delegate',
  'work.spec',
  'plan.change',
  'request.decide',
  'item.act',
]);

// The names the chat offers for what the page offers now: what the session may ask.
export function chatActionsFor(offered: readonly string[]): ChatActionName[] {
  return CHAT_ACTION_NAMES.filter((name) => {
    const of = CHAT_ACTION_OF[name];
    // No button of the page either, but it does something: only with a preview up.
    if (name === PREVIEW_RESTART) return offered.includes(name);
    if (name === ITEM_ACT) return ITEM_ACT_IDS.some((id) => offered.includes(id));

    return of === null ? name !== GAP_NOTE : offered.includes(of.action);
  });
}
