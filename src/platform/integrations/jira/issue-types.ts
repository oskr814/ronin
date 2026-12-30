import { hiddenType, issueType, projectType, type TrackerType } from '../contract/shown.js';

// JIRA's issue types (#1615), by their level and never by their name, which
// each site and language gives its own: 0 is an issue's and below it a
// subtask's, 1 an epic's, and more, what a site puts above its epics.

export interface JiraIssueType {
  id: string;
  name: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

export function trackerTypeOf({ id, name = '', hierarchyLevel: level = 0 }: Pick<JiraIssueType, 'id' | 'hierarchyLevel'> & { name?: string }): TrackerType {
  if (level > 1) return hiddenType(id, name);

  return level === 1 ? projectType(id, name) : issueType(id, name);
}

// As Ajustes lists them: the issues', their subtasks, the epics and what's above.
export function trackerTypesOf(types: JiraIssueType[]): TrackerType[] {
  const place = ({ hierarchyLevel: level = 0 }: JiraIssueType) => (level === 0 ? -Infinity : level);

  return [...types].sort((a, b) => place(a) - place(b)).map(trackerTypeOf);
}
