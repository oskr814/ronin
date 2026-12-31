import { z } from 'zod';
import { anyItem, app, text } from './fields.js';

// The page's buttons that take nothing, or only a reason (#1652): one action
// for all of them, by the id the page's own list gives (items/types.ts's
// ActionId). Those with words of their own, or that follow a flow (approving,
// merging, delegating, a spec), keep an action each.

export const ITEM_ACT = 'item.act';

type Takes = 'reason' | 'text' | 'app' | 'pr';

interface ItemAct {
  what: string;
  takes?: readonly Takes[];
  // Without a card: a step of the answer says it.
  quiet?: true;
}

// tone: keep, the agent reads it.
export const ITEM_ACTS = {
  'pause-work': { what: 'no se lanza nada más de este trabajo hasta reanudarlo; lo que ya corre termina', takes: ['reason'] },
  'resume-work': { what: 'reanuda el trabajo pausado' },
  'cancel-run': { what: 'corta ahora la corrida en curso y deja el trabajo pausado: lo que no subió se pierde', takes: ['reason'] },
  'finish-work': {
    what: 'termina el trabajo y lo cierra como hecho: el tracker lo muestra completado. Si alguien ya hizo lo que faltaba y el trabajo tiene que seguir, es unblock',
    takes: ['reason'],
  },
  'discard-work': { what: 'descarta el trabajo: el tracker lo cierra como no planeado', takes: ['reason'] },
  'close-issue': { what: 'cierra el issue como no planeado', takes: ['reason'] },
  unblock: { what: 'destraba el trabajo sin una respuesta, para volver a intentarlo; con una respuesta, work.answer' },
  'retry-spec': { what: 'vuelve a intentar un spec aprobado que no pudo empezar, sin cambiarlo' },
  'retry-writes': { what: 'vuelve a mandar lo que no se pudo escribir en el tracker o en la integración de código' },
  'link-pr': { what: 'vincula al issue un pull request que ya existe, uno de los `prs` que da /api/read/page', takes: ['pr'] },
  'resolve-conflicts': { what: 'trae la rama base al pull request y resuelve los conflictos' },
  'auto-merge-on': {
    what: 'el pull request se mergea solo cuando esté listo: el auto-merge de GitHub, a nombre de la persona, y en una parte de un spec, el de ronin. Si GitHub no lo deja (el repositorio no lo permite, o no hay nada que esperar), el motivo dice qué hacer: cuéntaselo, sin mergearlo por tu cuenta',
  },
  'auto-merge-off': { what: 'el pull request espera a que alguien lo mergee' },
  'internal-review': { what: 'vuelve a correr la review interna' },
  'rerun-checks': { what: 'vuelve a correr los checks que fallaron por algo de afuera, sin cambiar el código' },
  'undo-change': {
    what: 'deshace el último cambio sin enviar del pull request, si es de la persona: solo si te lo pide, y sin editar archivos en ese turno; se hace apenas termina tu respuesta, y `change` dice cuál es',
    quiet: true,
  },
  'preview-stop': { what: 'baja la preview', takes: ['app'], quiet: true },
  spike: { what: 'investiga el issue en solo lectura y le agrega una sección de contexto; con `text`, qué investigar', takes: ['text', 'app'] },
  prototype: { what: 'deja en el issue capturas de un cambio borrador, sin rama; con `text`, qué mostrar', takes: ['text', 'app'] },
} as const satisfies Record<string, ItemAct>;

export type ItemActId = keyof typeof ITEM_ACTS;

export const ITEM_ACT_IDS = Object.keys(ITEM_ACTS) as [ItemActId, ...ItemActId[]];

export const isItemAct = (id: string): id is ItemActId => Object.hasOwn(ITEM_ACTS, id);

const act = (id: ItemActId): ItemAct => ITEM_ACTS[id];

export const itemActCard = (id: ItemActId): boolean => !act(id).quiet;

const FIELDS: Takes[] = ['reason', 'text', 'app', 'pr'];

const listed = ITEM_ACT_IDS.map((id) => `${id}: ${act(id).what}${act(id).takes?.includes('reason') ? ' (con `reason`, por qué)' : ''}`).join('; ');

export const ITEM_ACT_ACTIONS = {
  [ITEM_ACT]: {
    summary: `Pide un botón de la página del ítem, si la página lo ofrece ahora: \`ronin-act item.act --action pause-work --reason '<por qué>'\`. Se hace en el momento y queda una tarjeta con lo que se hizo. Cuáles ofrece lo dice /api/read/page. Acciones: ${listed}.`,
    input: z
      .object({
        action: z.enum(ITEM_ACT_IDS).describe('El id de la acción, como lo da /api/read/page'),
        item: anyItem,
        reason: text.optional().describe('Por qué, si la persona lo dijo: queda como comentario suyo'),
        text: text.optional().describe('Con spike, qué investigar; con prototype, qué mostrar'),
        app: app.optional(),
        pr: z.number().int().positive().optional().describe('Con link-pr, el número del pull request'),
      })
      .strict()
      .superRefine((given, ctx) => {
        const takes = act(given.action).takes ?? [];
        for (const field of FIELDS)
          if (given[field] !== undefined && !takes.includes(field)) ctx.addIssue({ code: 'custom', path: [field], message: `${given.action} no lo lleva` });
        if (given.action === 'link-pr' && given.pr === undefined) ctx.addIssue({ code: 'custom', path: ['pr'], message: 'falta el pull request' });
      }),
  },
} as const;
