import { issueType, parentType, projectType, type TrackerType } from '../contract/shown.js';

// GitHub's types (#1615). An issue with sub-issues is still an issue, unless
// the connection says it's a project.
export const ISSUE = issueType('issue', 'Issue');
export const PARENT_ISSUE = parentType('parent', 'Issue padre');

export const GITHUB_TYPES: readonly TrackerType[] = [ISSUE, PARENT_ISSUE, projectType('milestone', 'Milestone')];
