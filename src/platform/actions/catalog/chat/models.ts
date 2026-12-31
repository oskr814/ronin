import { z } from 'zod';

// What a delegated work can run with, read and chosen from the chat (#1137):
// the same as Modelo in Delegar a ronin (apps/api/dashboard/chat/actions/run-models.ts).

export const delegateRun = z
  .object({
    agent: z.string().trim().min(1).max(40).describe('El `agent` que da /api/read/models'),
    level: z.enum(['fast', 'balanced', 'advanced', 'ultra']).optional().describe('Uno de sus niveles'),
    model: z.string().trim().min(1).max(200).optional().describe('El `model` de uno de los que da /api/read/models, en lugar de un nivel'),
  })
  .strict()
  .refine((run) => (run.level === undefined) !== (run.model === undefined), { message: 'lleva `level` o `model`, uno de los dos' })
  .describe('Con qué corre todo el trabajo, solo si la persona lo dijo: léelo antes con /api/read/models. Sin él, lo del workspace');
