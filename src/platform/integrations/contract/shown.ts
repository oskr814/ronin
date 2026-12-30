import type { ProjectKind } from './projects.js';

// How each type of a tracker is listed (#1615): as an issue, as a project
// or not at all, one of the three and never two, so nothing is there twice.
// Each integration says its types, what each one is on its own and what it
// can be; an admin's choice lives in the connection's config
// (`issues.types`), and only while the type still takes it. It decides what's
// listed without asking: what ronin has goes on being seen, and anything
// opens by its key.

export type ShownAs = 'issue' | 'project' | 'hidden';

export interface TrackerType {
  id: string;
  name: string;
  default: ShownAs;
  // What it can be. Only one: it can't be changed.
  options: readonly ShownAs[];
}

// The choices saved, by the type's id: only the ones that aren't its default.
export type TypeChoices = Record<string, ShownAs>;

const SHOWN: ReadonlySet<unknown> = new Set<ShownAs>(['issue', 'project', 'hidden']);

export const isShownAs = (value: unknown): value is ShownAs => SHOWN.has(value);

export function typeChoicesOf(value: unknown): TypeChoices {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};

  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, ShownAs] => isShownAs(entry[1])));
}

export const issueType = (id: string, name: string): TrackerType => ({ id, name, default: 'issue', options: ['issue', 'hidden'] });
export const projectType = (id: string, name: string): TrackerType => ({ id, name, default: 'project', options: ['project', 'hidden'] });
export const hiddenType = (id: string, name: string): TrackerType => ({ id, name, default: 'hidden', options: ['hidden'] });
// The only one that can be either: an issue that has others in it.
export const parentType = (id: string, name: string): TrackerType => ({ id, name, default: 'issue', options: ['issue', 'project', 'hidden'] });

export function shownAs(type: Pick<TrackerType, 'id' | 'default' | 'options'>, choices: TypeChoices): ShownAs {
  const chosen = Object.hasOwn(choices, type.id) ? choices[type.id] : undefined;

  return chosen && type.options.includes(chosen) ? chosen : type.default;
}

// A work's: an issue where the tracker doesn't say its type.
export const workShownAs = (work: { type?: TrackerType }, choices: TypeChoices): ShownAs => (work.type ? shownAs(work.type, choices) : 'issue');

// A project's, by what it is and, where the tracker has several types of
// that (JIRA's level of the epics), which one.
export function projectShownAs(project: { kind: ProjectKind; type?: string | null }, choices: TypeChoices): ShownAs {
  const id = project.type ?? project.kind;

  return shownAs(project.kind === 'parent' ? parentType(id, '') : projectType(id, ''), choices);
}
