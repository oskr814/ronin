import { z } from 'zod';
import { activeRepo } from '../agents/repo-context.js';
import { githubParts } from './github-path.js';
import { hasMention } from './mention.js';
import { ActionRefused } from './refused.js';

// The one thing a run writes on GitHub by the API's own path (#1652): a
// general comment on its own pull request, and only in a run a person asked
// for (`comments` in its scope). Everything else it changes outside goes
// through its actions, which check what each one needs.

// What an agent of a run says to people, wherever it goes.
export const commentText = z
  .string()
  .trim()
  .min(1)
  .max(4_000)
  .refine((s) => !hasMention(s), { message: 'no se puede escribir @ seguido de un nombre: menciona a la persona por su rol' });

const comment = z.object({ body: commentText }).strict();

export interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

// tone: keep, answers to the agent.
const ONLY_READS = 'esta corrida solo lee GitHub así: lo que cambia afuera lo pide con sus acciones';
const ONLY_COMMENTS = (pr: number) =>
  // tone: keep, an answer to the agent.
  `así, esta corrida solo escribe un comentario general en su PR: POST /repos/dueño/nombre/issues/${pr}/comments, con {"body": "…"}; un hilo se responde con pr.reply, y lo demás, con sus acciones`;

// The text it leaves on the run's pull request, or why it can't. Whose
// repository it is, checkOwnRepo says, inside the run's own.
export function runComment(scope: { prNumber?: number; comments?: true }, { method, path, body }: Call): string {
  if (!scope.comments || scope.prNumber === undefined) throw new ActionRefused(ONLY_READS);

  const { inside, query } = githubParts(path);
  if (method !== 'POST' || inside !== `/issues/${scope.prNumber}/comments` || query.length) throw new ActionRefused(ONLY_COMMENTS(scope.prNumber));

  const given = comment.safeParse(body ?? {});
  if (!given.success) throw new ActionRefused(given.error.issues.map((i) => `body.${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '));

  return given.data.body;
}

export function checkOwnRepo({ path }: Pick<Call, 'path'>): void {
  const { repo } = githubParts(path);
  const own = activeRepo().productRepo;
  // tone: keep, an answer to the agent.
  if (repo.toLowerCase() !== own.toLowerCase()) throw new ActionRefused(`esta corrida solo comenta en ${own}`);
}
