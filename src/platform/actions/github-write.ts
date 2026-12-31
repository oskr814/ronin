import { githubParts } from './github-path.js';
import { ActionRefused } from './refused.js';

// What an agent of the chat may write of GitHub by its API's own paths
// (#1652), as the person who asked for it: how a repository's work is sorted,
// which ronin has no button for. A list, as what it reads (github-path.ts):
// the code, who gets in, what runs and what's released aren't in it, and what
// the page has a button or a flow for is refused, saying which.

export interface GithubWrite {
  repo: string;
  rest: string;
  // The issue or pull request it changes, for its page to be read again.
  number: number | null;
  // What the chat shows as a step of the answer.
  did: string;
}

type Body = Record<string, unknown>;

interface Shape {
  method: string;
  shape: RegExp;
  // What the body may have. The first group of `shape`, when it's a number, is the item's.
  keys: readonly string[];
  did: (number: string) => string;
}

const SHAPES: Shape[] = [
  { method: 'POST', shape: /^\/issues\/(\d+)\/labels$/, keys: ['labels'], did: (n) => `Agregó etiquetas a #${n}` },
  { method: 'DELETE', shape: /^\/issues\/(\d+)\/labels\/[^/]+$/, keys: [], did: (n) => `Quitó una etiqueta de #${n}` },
  { method: 'POST', shape: /^\/issues\/(\d+)\/assignees$/, keys: ['assignees'], did: (n) => `Asignó #${n}` },
  { method: 'DELETE', shape: /^\/issues\/(\d+)\/assignees$/, keys: ['assignees'], did: (n) => `Quitó a alguien de #${n}` },
  { method: 'PATCH', shape: /^\/issues\/(\d+)$/, keys: ['milestone', 'state'], did: (n) => `Cambió #${n} en GitHub` },
  { method: 'POST', shape: /^\/issues\/(\d+)\/reactions$/, keys: ['content'], did: (n) => `Reaccionó en #${n}` },
  { method: 'POST', shape: /^\/(?:issues|pulls)\/comments\/\d+\/reactions$/, keys: ['content'], did: () => 'Reaccionó a un comentario' },
  { method: 'POST', shape: /^\/labels$/, keys: ['name', 'color', 'description'], did: () => 'Creó una etiqueta' },
  { method: 'PATCH', shape: /^\/labels\/[^/]+$/, keys: ['new_name', 'color', 'description'], did: () => 'Cambió una etiqueta' },
  { method: 'POST', shape: /^\/milestones$/, keys: ['title', 'description', 'due_on'], did: () => 'Creó un hito' },
  { method: 'PATCH', shape: /^\/milestones\/\d+$/, keys: ['title', 'description', 'due_on', 'state'], did: () => 'Cambió un hito' },
];

// tone: keep, answers to the agent.
const INSTEAD: Array<[RegExp, string]> = [
  [/^\/pulls\/\d+\/merge$/, 'mergear se pide con pr.merge'],
  [/^\/pulls\/\d+\/reviews/, 'aprobar se pide con pr.approve, y pedir cambios, con `ronin POST /api/items/<ítem>/files/actions`'],
  [/^\/pulls\/\d+\/requested_reviewers$/, 'la review se pide con `ronin POST /api/items/<ítem>/decision` y "reviewers"'],
  [/^\/pulls\/\d+\/comments/, 'un comentario del código se responde con comment.reply'],
  [/^\/issues\/(?:\d+\/)?comments/, 'un comentario se deja con `ronin POST /api/items/<ítem>/comment`'],
  [/^\/issues$/, 'los issues se crean con issues.create'],
  [
    /^\/(?:issues|pulls)\/\d+$/,
    'el título, la descripción y el estado se cambian con `ronin POST /api/items/<ítem>/edit` o `/decision`, y un issue se cierra con item.act',
  ],
  [/^\/(?:contents|git|merges|branches|pulls$)/, 'el código no se cambia por la API: va en la rama de la conversación, en Cambiar'],
  [/^\/actions/, 'los checks que fallaron se vuelven a correr con item.act y rerun-checks; un workflow no se lanza desde aquí'],
];

// tone: keep, an answer to the agent.
const NONE = 'desde aquí no se escribe eso en GitHub: `ronin-act github --help` dice qué sí';

const insteadOf = (inside: string) => INSTEAD.find(([shape]) => shape.test(inside))?.[1] ?? NONE;

// ronin's own labels say how its work is: putting or taking one isn't sorting.
const OWN_LABEL = /^ronin\b/i;

function labelsOf({ labels, name, new_name: renamed }: Body, inside: string): unknown[] {
  const inPath = /\/labels\/([^/]+)$/.exec(inside)?.[1];

  return [...(Array.isArray(labels) ? labels : []), name, renamed, inPath && decodeURIComponent(inPath)];
}

export function githubWrite(method: string, path: string, body: Body = {}): GithubWrite {
  const { repo, inside, query } = githubParts(path);
  const found = SHAPES.find((s) => s.method === method && s.shape.test(inside));
  if (!found || query.length) throw new ActionRefused(insteadOf(inside));

  const given = Object.keys(body);
  const extra = given.filter((key) => !found.keys.includes(key));
  if (extra.length) throw new ActionRefused(found.keys.includes('milestone') ? insteadOf(inside) : `body: aquí no va ${extra.join(', ')}`);
  // tone: keep, an answer to the agent.
  if (found.keys.length && !given.length) throw new ActionRefused(`body: falta ${found.keys.join(' o ')}`);
  // Closing goes by its own button: ronin's work on it ends there too.
  if (found.keys.includes('milestone') && body.state !== undefined && body.state !== 'open') throw new ActionRefused(insteadOf(inside));
  // tone: keep, an answer to the agent.
  if (labelsOf(body, inside).some((label) => typeof label === 'string' && OWN_LABEL.test(label))) throw new ActionRefused('las etiquetas de ronin no se tocan');

  const number = found.shape.exec(inside)?.[1];

  return { repo, rest: inside, number: number ? Number(number) : null, did: found.did(number ?? '') };
}
