import { z } from 'zod';
import { ActionRefused } from '@platform/actions/refused.js';
import { hasMention } from '@platform/actions/mention.js';
import { published, text } from './fields.js';

// What an agent of the chat may write by ronin's own API (#1652), as the
// person who writes to it. Two kinds: what the page has a button for goes on
// as that button (`action`), with its rules, its card and Volver a intentar;
// and a few routes that are only a call. The rest is refused, saying what to
// use when there's something: a flow is never gone around.

export interface PageWrite {
  kind: 'page';
  // The id in the item's list (items/types.ts's ActionId).
  action: string;
  // The item as the path names it: `#27`, `northwind/shoppingcart#27`, `PROJ-12`.
  item: string;
  input: Record<string, unknown>;
}

export interface ApiWrite {
  kind: 'api';
  // What the chat shows as a step of the answer.
  did: string;
}

const title = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((s) => !/[\r\n]/.test(s), { message: 'va en una sola línea' })
  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre' });

// As long as what the chat reads of one: it's written again whole.
const description = z.string().trim().min(1).max(12_000);

const login = z
  .string()
  .trim()
  .regex(/^@?[A-Za-z0-9][\w.-]{0,99}$/, { message: 'un usuario, como ana-dev' })
  .transform((name) => name.replace(/^@/, ''));

const comment = z
  .object({ on: z.enum(['issue', 'pr']), text: published })
  .strict()
  .transform(({ on, text: body }) => ({ action: 'comment', input: { on, body } }));

const edit = z
  .object({ on: z.enum(['issue', 'pr']), title: title.optional(), body: description.optional() })
  .strict()
  .refine((given) => given.title !== undefined || given.body !== undefined, { message: 'falta qué cambiar: title, body o los dos' })
  .transform(({ on, ...input }) => ({ action: on === 'pr' ? 'edit-pr' : 'edit-issue', input }));

const decision = z.discriminatedUnion('decision', [
  z
    .object({ decision: z.literal('close'), text: text.optional() })
    .strict()
    .transform(({ text: reason }) => ({ action: 'close-pr', input: reason ? { reason } : {} })),
  z
    .object({ decision: z.literal('draft') })
    .strict()
    .transform(() => ({ action: 'to-draft', input: {} })),
  z
    .object({ decision: z.literal('ready') })
    .strict()
    .transform(() => ({ action: 'to-ready', input: {} })),
  z
    .object({ decision: z.literal('reviewers'), ask: z.array(login).min(1).max(10) })
    .strict()
    .transform(({ ask }) => ({ action: 'ask-review', input: { people: ask } })),
]);

const onFiles = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('resolve'), threadId: z.string().trim().min(1).max(200) })
    .strict()
    .transform(({ threadId }) => ({ action: 'resolve-thread', input: { thread: threadId } })),
  z
    .object({ action: z.literal('submit'), event: z.literal('REQUEST_CHANGES'), text: published })
    .strict()
    .transform(({ text: body }) => ({ action: 'request-changes', input: { body } })),
]);

type Translate = z.ZodType<{ action: string; input: Record<string, unknown> }>;

const PAGE: Record<string, Translate> = { comment, edit, decision, 'files/actions': onFiles };

// The page's ids those come to, and whether each leaves a card.
export const WRITE_CARDS = {
  comment: true,
  'edit-pr': true,
  'edit-issue': true,
  'close-pr': true,
  'to-draft': true,
  'to-ready': true,
  'ask-review': false,
  'resolve-thread': false,
  'request-changes': true,
} as const;

export type WriteActionId = keyof typeof WRITE_CARDS;

export const isWriteAction = (id: string): id is WriteActionId => Object.hasOwn(WRITE_CARDS, id);

// An item as people write it, or its id in the dashboard as one segment.
const ITEM = String.raw`(?:[\w.-]+\/)?(?:[\w.-]*#\d+|[A-Za-z][A-Za-z0-9_]*-\d+)`;
const ON_ITEM = new RegExp(`^/api/items/(${ITEM})/(.+)$`);

const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';

// Only a call: each checks in its route who may do it, and touches only ronin.
const CALLS: Array<{ method: string; shape: RegExp; did: string }> = [
  { method: 'POST', shape: new RegExp(`^/api/items/${ITEM}/files/findings/${UUID}/resolve$`), did: 'Resolvió un hallazgo' },
  { method: 'POST', shape: new RegExp(`^/api/items/${ITEM}/files/findings/${UUID}/reopen$`), did: 'Volvió a abrir un hallazgo' },
  { method: 'POST', shape: /^\/api\/projects\/\d{1,15}\/refresh$/, did: 'Volvió a leer el proyecto' },
  { method: 'PUT', shape: /^\/api\/follows$/, did: 'Lo agregó a lo que sigues' },
  { method: 'DELETE', shape: new RegExp(`^/api/follows/${ITEM}$`), did: 'Lo quitó de lo que sigues' },
];

// tone: keep, the agent reads it.
export const WRITES_HELP = [
  'POST /api/items/<ítem>/comment {"on":"issue"|"pr","text"}: un comentario',
  'POST /api/items/<ítem>/edit {"on":"issue"|"pr","title"?,"body"?}: cambia el título o la descripción, que se reemplaza entera (léela antes)',
  'POST /api/items/<ítem>/decision {"decision":"close","text"?}: cierra el pull request sin mergear; con "draft" o "ready", lo vuelve a borrador o lo pasa a listo; {"decision":"reviewers","ask":["ana-dev"]} le pide la review a alguien, por su usuario',
  'POST /api/items/<ítem>/files/actions {"action":"resolve","threadId"}: resuelve una conversación del código, con el id que da /api/read/page; {"action":"submit","event":"REQUEST_CHANGES","text"} pide cambios',
  'POST /api/items/<ítem>/files/findings/<id>/resolve, o /reopen: un hallazgo',
  'POST /api/projects/<número>/refresh: vuelve a leer un proyecto de su tracker',
  // tone: keep, a field's name.
  'PUT /api/follows {"item","kind":"issue"|"pr","repo","title"} y DELETE /api/follows/<ítem>: lo que sigue la persona',
].join('; ');

// tone: keep, answers to the agent.
const USE = {
  approve: 'aprobar se pide con pr.approve',
  merge: 'mergear se pide con pr.merge',
  actions: 'los botones de la página se piden con item.act, y delegar, con work.delegate',
  vars: 'las variables de la preview se piden con preview.vars: la persona escribe los valores en su tarjeta',
  tools: 'una herramienta se conecta con tool.connect: un administrador escribe la credencial en su tarjeta. Cambiarla, pausarla o quitarla se hace en Ajustes',
  settings: 'los ajustes y el equipo no se cambian desde el chat: se hace en Ajustes',
  deploys: 'los despliegues no se piden desde el chat: se hace en su página',
  none: 'esa ruta no se escribe desde aquí: `ronin-act ronin --help` dice cuáles sí',
};

function insteadOf(path: string, body: unknown): string {
  const { decision: asked, event } = (body ?? {}) as { decision?: unknown; event?: unknown };
  if (asked === 'approve' || event === 'APPROVE') return USE.approve;
  if (asked === 'merge') return USE.merge;
  if (/\/actions$/.test(path) && !path.endsWith('/files/actions')) return USE.actions;
  if (path.includes('/preview-vars')) return USE.vars;
  if (/^\/api\/settings\/workspaces\/[^/]+\/tools\b/.test(path)) return USE.tools;
  if (/^\/api\/(?:settings|portal-admin|version|programs)\b/.test(path)) return USE.settings;
  if (path.startsWith('/api/deploys')) return USE.deploys;

  return USE.none;
}

export function writtenPath(given: string): string {
  const path = given
    .trim()
    .replace(/^(?!\/)/, '/')
    .replace(/\/$/, '');
  try {
    return decodeURIComponent(path);
  } catch {
    throw new ActionRefused(USE.none);
  }
}

export function dashboardWrite(method: string, given: string, body: unknown): PageWrite | ApiWrite {
  const path = writtenPath(given);
  const [, item, what] = ON_ITEM.exec(path) ?? [];
  const translate = method === 'POST' && item && what && Object.hasOwn(PAGE, what) ? PAGE[what] : undefined;
  if (translate) {
    const parsed = translate.safeParse(body ?? {});
    if (parsed.success) return { kind: 'page', item: item!, ...parsed.data };

    const instead = insteadOf(path, body);
    throw new ActionRefused(instead === USE.none ? parsed.error.issues.map((i) => `body.${i.path.join('.')}: ${i.message}`).join('; ') : instead);
  }

  const call = CALLS.find((c) => c.method === method && c.shape.test(path));
  if (!call) throw new ActionRefused(insteadOf(path, body));

  return { kind: 'api', did: call.did };
}
