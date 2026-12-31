import { ActionRefused } from './refused.js';

// What an agent may read of GitHub by its API's own paths (#1652): a list of
// what a repository is made of, and nothing of how it's set up (its secrets,
// variables, webhooks, keys, runners or who has access). A path that isn't
// one of these is refused, also one GitHub adds later.

export interface GithubPath {
  // As the agent wrote it: who serves it says whether it's one it may read.
  repo: string;
  // From the repository on, with its query: `/issues/3?per_page=5`, or '' for the repository.
  rest: string;
  // The end of a job's log: text from outside, which may print a credential.
  log: boolean;
}

const PARTS = new Set([
  'assignees',
  'branches',
  'check-runs',
  'check-suites',
  'comments',
  'commits',
  'compare',
  'contents',
  'contributors',
  'git',
  'issues',
  'labels',
  'languages',
  'license',
  'milestones',
  'pulls',
  'readme',
  'releases',
  'statuses',
  'tags',
  'topics',
]);

// Of Actions, only what ran: never its secrets, variables, caches or runners.
const ACTIONS = [/^\/actions\/runs(\/\d+(\/(jobs|attempts\/\d+(\/jobs)?))?)?$/, /^\/actions\/jobs\/\d+(\/logs)?$/, /^\/actions\/workflows(\/[^/]+(\/runs)?)?$/];
const LOG = /^\/actions\/jobs\/\d+\/logs$/;

const NAME = /^[\w.-]+$/;

// tone: keep, answers to the agent.
const SHAPE = 'la ruta va como en la API de GitHub: /repos/dueño/nombre/pulls/27';

function segmentsOf(path: string): string[] {
  const decoded = path.split('/').map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new ActionRefused(SHAPE);
    }
  });
  // Each one goes to GitHub written again: none can climb out of the repository.
  const climbs = (part: string) => part.split(/[/\\]/).some((piece) => piece === '' || piece === '.' || piece === '..');
  if (decoded.some((part) => climbs(part) || /[\u0000-\u001f\u007f]/.test(part))) throw new ActionRefused(SHAPE);

  return decoded;
}

// A path split, each part written again: read or written, it goes by here.
export function githubParts(given: string): { repo: string; parts: string[]; inside: string; query: string[] } {
  const [path = '', ...query] = given.trim().split('?');
  if (!path.startsWith('/repos/') || path.includes('#')) throw new ActionRefused(SHAPE);

  const [owner = '', name = '', ...parts] = segmentsOf(path.slice('/repos/'.length).replace(/\/$/, ''));
  if (!NAME.test(owner) || !NAME.test(name)) throw new ActionRefused(SHAPE);

  return { repo: `${owner}/${name}`, parts, inside: parts.map((part) => `/${encodeURIComponent(part)}`).join(''), query };
}

export function githubPath(given: string): GithubPath {
  const { repo, parts, inside, query } = githubParts(given);
  const known = parts[0] === 'actions' ? ACTIONS.some((shape) => shape.test(inside)) : parts.length === 0 || PARTS.has(parts[0]!);
  const settings = parts[0] === 'branches' && parts.includes('protection');
  // tone: keep, an answer to the agent.
  if (!known || settings) throw new ActionRefused(`desde aquí no se lee ${inside}: solo el código, los issues, los pull requests, los checks y las releases`);
  // `owner:branch` compares with a fork, which may be a repository this one doesn't open.
  // tone: keep, an answer to the agent.
  if (parts[0] === 'compare' && parts.join('/').includes(':')) throw new ActionRefused('solo se comparan ramas o commits del mismo repositorio');

  return { repo, rest: `${inside}${query.length ? `?${query.join('?')}` : ''}`, log: LOG.test(inside) };
}
