import { z } from 'zod';
import { anyItem } from './fields.js';

// The findings kept here, on the change itself: one review with a comment on
// each one's line. Offered to the chat only
// (apps/api/dashboard/chat/actions/publish-findings.ts).

export const FINDING_CHAT_ACTIONS = {
  'findings.publish': {
    summary:
      'Publica en el pull request los hallazgos sin resolver, a nombre de la persona: una sola revisión, con un comentario en la línea de cada uno, que se puede resolver. Solo si la persona lo pide. El texto lo arma ronin con lo que ya guardó: no lo redactes. Sin `findings`, todos los que faltan publicar; con `findings`, solo esos («solo los errores»), con sus ids de /api/read/findings. Los ya publicados y los desactualizados no salen. Se hace en el momento y queda una tarjeta con la lista: no la repitas. Publicarlos no los resuelve.',
    input: z
      .object({
        item: anyItem,
        findings: z.array(z.uuid()).min(1).max(100).optional().describe('Los ids de los que se publican, como los da /api/read/findings; sin él, todos'),
      })
      .strict(),
  },
} as const;

export const FINDING_CHAT_ACTION_OF = {
  'findings.publish': { action: 'publish-findings', card: true },
} as const;
