import { z } from 'zod';
import { app, namedIssue as item, repoName, text } from './fields.js';

// Asking for a spec from the chat (#1146, 1), as its button does: done at once,
// with a card of what was done (#1334). The buttons that take nothing, or only a
// reason, go together in item.act (item-act.ts).

export const PAGE_CHAT_ACTIONS = {
  'work.spec': {
    summary:
      'Pide el spec de un issue que ya existe, o convierte en spec uno bloqueado cuando lo que falta es más que una respuesta: ronin conversa el spec con la persona en el chat del issue y, al aprobarlo, su plan reemplaza el arreglo. En el chat de un ítem, el de la página; en el del workspace, el que nombra `item`. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z
      .object({
        item,
        repo: repoName.optional().describe('Dónde se trabaja un issue de Jira o Linear (dueño/nombre): va si el workspace tiene varios repositorios'),
        text: text.optional().describe('Por dónde empezar: el primer mensaje del spec, a nombre de la persona'),
        app: app.optional(),
      })
      .strict(),
  },
} as const;

// Its id in the item's list (items/types.ts's ActionId).
export const PAGE_CHAT_ACTION_OF = {
  'work.spec': { action: 'spec', card: true },
} as const satisfies Record<keyof typeof PAGE_CHAT_ACTIONS, { action: string; card: boolean }>;
