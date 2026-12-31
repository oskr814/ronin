import { z } from 'zod';
import { TITLE_MAX, TITLE_TOO_LONG } from '@platform/titles.js';
import { hasMention } from '@platform/actions/mention.js';
import { covers, withoutCitations } from '@platform/actions/spec-refs.js';
import { namedIssue } from './fields.js';

// The parts of a plan already made (#1241): changed, added or removed, several
// in one request (#1652), on one card. No button of the page: apps/api/dashboard/chat/actions/plan-change.ts. Their limits are the plan's own (tasks.set).

const noMention = (s: string) => !hasMention(s);
const MENTION = { message: 'no se puede escribir @ seguido de un nombre' };

const partNumber = z.number().int().min(1).max(30);

const title = withoutCitations(
  z
    .string()
    .trim()
    .min(1)
    .max(TITLE_MAX, TITLE_TOO_LONG)
    .refine((s) => !s.includes('\n'), { message: 'el título va en una línea' })
    .refine(noMention, MENTION),
);

const body = withoutCitations(z.string().trim().min(1).max(6_000).refine(noMention, MENTION));

// The plan, when it isn't the conversation's (#1608): by its spec's issue, or one of its parts'.
const item = namedIssue.describe(
  'El issue del spec o el de una de sus partes, si no es el de esta conversación: la clave de Jira o Linear (PROJ-12) o dueño/nombre#27. En el chat del workspace va siempre',
);

const DETAIL = 'en Markdown, que se entiende sin el spec: qué hace, sus criterios de aceptación, los archivos o zonas que toca y sus pruebas';

// A new part has no number yet: another change of the same request names it by this.
const ref = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'va en minúsculas, con letras, números y guiones: "buscador"');

const dependsOn = z.array(z.union([partNumber, ref])).max(30);

const change = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('edit').describe('Cambiar una parte: solo va lo que cambia'),
      part: partNumber.describe('El número de la parte'),
      title: title.optional(),
      body: body.optional().describe(`El detalle completo como queda, que reemplaza al anterior entero, ${DETAIL}`),
      dependsOn: dependsOn.optional().describe('Todas las partes anteriores de las que depende, por su número o su ref; [] si de ninguna'),
      covers: covers.optional(),
    })
    .strict()
    .refine((i) => i.title !== undefined || i.body !== undefined || i.dependsOn !== undefined || i.covers !== undefined, {
      message: 'falta qué cambia: title, body, dependsOn o covers',
    }),
  z
    .object({
      kind: z.literal('add').describe('Agregar una parte'),
      ref: ref.optional().describe('Un nombre corto, solo si otro cambio del pedido depende de ella ("buscador")'),
      at: partNumber.optional().describe('El número de la parte antes de la que va; sin él, va al final. Varias con el mismo quedan en el orden del pedido'),
      title,
      body: body.describe(`Su detalle, ${DETAIL}`),
      dependsOn: dependsOn.default([]).describe('Las partes anteriores de las que depende, por su número o su ref'),
      covers: covers.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('remove').describe('Quitar una parte'), part: partNumber.describe('El número de la parte') }).strict(),
]);

export const PLAN_CHAT_ACTIONS = {
  'plan.change': {
    summary:
      'Pide cambiar, agregar o quitar partes del plan que todavía no empezaron, todas en un solo pedido: se hacen todas o ninguna, y si una no se puede dice cuál y por qué. Los números son siempre los que dio /api/read/plan, aunque otro cambio del pedido los corra. No se agrega ni se quita nada antes de una parte que ya empezó, ni se quita una de la que otra depende sin cambiar también eso. Se hace en el momento, queda una tarjeta con lo que se hizo, y responde con el plan como quedó.',
    input: z
      .object({
        item,
        plan: z
          .string()
          .regex(/^[0-9a-f]{12}$/, 'va como lo dio /api/read/plan')
          .describe('El `plan` que dio /api/read/plan, o el último plan.change: si el plan ya es otro, no se hace nada'),
        changes: z.array(change).min(1).max(60).describe('Los cambios, cada parte en uno solo'),
      })
      .strict(),
  },
} as const;

export const PLAN_CHAT_ACTION_OF = {
  'plan.change': { action: 'plan-change', card: true },
} as const satisfies Record<keyof typeof PLAN_CHAT_ACTIONS, { action: string; card: boolean }>;
