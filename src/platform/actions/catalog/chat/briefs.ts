import { z } from 'zod';
import { repoName, text } from './fields.js';

// The issues the morning's brief proposes (#961): written whole, for a
// person to decide. Nothing is created by asking. And the person's own
// adjustments of it.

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
  'brief.adjust': {
    summary:
      'Ajusta el resumen de la mañana de quien te escribe, cuando lo pide: qué no contarle o mirar distinto («no me avises de dependencias»), la hora, los avisos urgentes o el correo. Es solo suyo, y se hace en el momento. Sin nada, dice cómo está y los ajustes que hay, con su id. Lo que se revisa en todo el workspace lo cambia un administrador en Seguimiento.',
    input: z
      .object({
        add: z
          .array(line(200))
          .min(1)
          .max(5)
          .optional()
          .describe('Lo que pidió, cada cosa en una frase corta que se entienda sola: «Sin dependencias», «Builds: solo si fallan dos veces seguidas»'),
        remove: z.array(z.string().uuid()).min(1).max(20).optional().describe('El id de los ajustes que ya no quiere'),
        at: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .optional()
          .describe('La hora del resumen, como 08:00'),
        enabled: z.boolean().optional().describe('Si quiere el resumen'),
        urgent: z.boolean().optional().describe('Si quiere avisos urgentes durante el día'),
        mail: z.boolean().optional().describe('Si lo quiere también por correo'),
      })
      .strict(),
  },
} as const;

export const BRIEF_CHAT_ACTION_OF = {
  'issues.propose': { action: 'propose-issues', card: true },
  'brief.adjust': { action: 'brief-adjust', card: true },
} as const;
