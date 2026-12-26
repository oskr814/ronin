import { z } from 'zod';

// What a run reads of GitHub: the agent has no credential of its own, so ronin
// reads for it, only in the run's repository. Nothing here writes. The chat has
// its own (chat.ts, `read.*`), with the access of who wrote the message.

const issue = z.number().int().positive();
// tone: keep, the agent reads it.
const pr = issue.optional().describe('El número del PR; sin él, el de esta corrida');

export const RUN_READ_ACTIONS = {
  'issue.read': {
    // tone: keep, the agent reads it.
    summary: 'Lee un issue del repositorio en GitHub: su título, su estado, su descripción y todos sus comentarios. Solo lee.',
    input: z.object({ number: issue.describe('El número del issue') }),
  },
  'pr.read': {
    summary:
      // tone: keep, the agent reads it.
      'Lee un PR del repositorio: su título, su descripción, su estado, sus ramas y los archivos que cambia. Con comments, también sus comentarios, sus reviews y sus hilos, resueltos incluidos. Solo lee.',
    input: z.object({ number: pr, comments: z.boolean().default(false).describe('true para traer también la conversación entera') }),
  },
  'pr.diff': {
    // tone: keep, the agent reads it.
    summary: 'Muestra el diff de un PR del repositorio como está ahora en GitHub, entero o de un archivo. Solo lee.',
    input: z.object({ number: pr, path: z.string().trim().min(1).max(500).optional().describe('Solo el de este archivo, con su ruta exacta') }),
  },
  'pr.checks': {
    // tone: keep, the agent reads it.
    summary: 'Muestra los checks del último commit de un PR del repositorio y, de los que fallaron, el final de su log. Solo lee.',
    input: z.object({ number: pr }),
  },
} as const;

export type RunReadName = keyof typeof RUN_READ_ACTIONS;

// For a task's `allowed`.
export const RUN_READS = Object.keys(RUN_READ_ACTIONS) as RunReadName[];

export const isRunRead = (name: string): name is RunReadName => Object.hasOwn(RUN_READ_ACTIONS, name);
