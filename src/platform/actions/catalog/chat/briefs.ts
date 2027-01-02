import { z } from 'zod';
import { repoName, text } from './fields.js';

// The issues the morning's brief proposes (#961): written whole, for a
// person to decide. Nothing is created by asking.

const line = (max: number) => z.string().trim().min(1).max(max);

export const BRIEF_CHAT_ACTIONS = {
  'issues.propose': {
    summary:
      'Propone issues desde el resumen del workspace, hasta 3 en un solo pedido. No crea nada: queda una tarjeta donde la persona los lee y decide cuáles crear. Para crear uno que la persona pidió, `issues.create`.',
    input: z
      .object({
        issues: z
          .array(
            z
              .object({
                id: z.string().uuid().optional().describe('El de uno ya propuesto, para actualizarlo en lugar de proponerlo otra vez'),
                worse: line(300).optional().describe('Solo con el `id` de uno descartado: qué empeoró desde entonces'),
                repo: repoName.optional().describe('En qué repositorio, como dueño/nombre. Se puede omitir si solo hay uno'),
                title: line(200),
                body: text.describe('El issue entero, en Markdown: qué pasa, desde cuándo, dónde y qué debería pasar. Sin datos de personas'),
                reason: line(120).describe('En qué se basa, en pocas palabras: «212 veces desde ayer · 87 personas»'),
                type: line(80).optional().describe('El tipo en el tracker, por su nombre, si tiene tipos'),
              })
              .strict(),
          )
          .min(1)
          .max(3),
        checked: z
          .boolean()
          .optional()
          .describe('true cuando ya leíste los que otra persona propuso mientras tanto y los tuyos son distintos: solo si un rechazo lo pidió'),
      })
      .strict(),
  },
} as const;

export const BRIEF_CHAT_ACTION_OF = {
  'issues.propose': { action: 'propose-issues', card: true },
} as const;
