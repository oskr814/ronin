import { issueType, projectType, type TrackerType } from '../contract/shown.js';

// Linear's types (#1615). Its initiatives aren't read.
export const ISSUE = issueType('issue', 'Issue');

export const LINEAR_TYPES: readonly TrackerType[] = [ISSUE, projectType('project', 'Proyecto')];
