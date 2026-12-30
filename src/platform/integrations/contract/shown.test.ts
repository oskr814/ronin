import { describe, expect, it } from 'vitest';
import { trackerTypeOf, trackerTypesOf } from '../jira/issue-types.js';
import { hiddenType, issueType, parentType, projectShownAs, projectType, shownAs, typeChoicesOf, workShownAs } from './shown.js';

// How each type of a tracker is listed (#1615).
describe('how a type is shown', () => {
  it('is its default until something it can be is chosen', () => {
    const task = issueType('3', 'Tarea');
    const epic = projectType('1', 'Épico');
    const parent = parentType('parent', 'Issue padre');

    expect([shownAs(task, {}), shownAs(epic, {}), shownAs(parent, {})]).toEqual(['issue', 'project', 'issue']);
    expect([shownAs(task, { 3: 'hidden' }), shownAs(epic, { 1: 'hidden' }), shownAs(parent, { parent: 'project' })]).toEqual(['hidden', 'hidden', 'project']);
  });

  it('never is what it can not be: an epic an issue, a task a project, a type above the epic anything', () => {
    expect(shownAs(projectType('1', 'Épico'), { 1: 'issue' })).toBe('project');
    expect(shownAs(issueType('3', 'Tarea'), { 3: 'project' })).toBe('issue');
    expect(shownAs(hiddenType('5', 'Iniciativa'), { 5: 'project' })).toBe('hidden');
  });

  it('a project goes by its type and, without it, by its kind; a work without a type is an issue', () => {
    expect(projectShownAs({ kind: 'epic', type: '1' }, { 1: 'hidden' })).toBe('hidden');
    expect(projectShownAs({ kind: 'epic', type: null }, { 1: 'hidden' })).toBe('project');
    expect(projectShownAs({ kind: 'parent' }, {})).toBe('issue');
    expect(workShownAs({}, { issue: 'hidden' })).toBe('issue');
  });

  it('reads only the choices that are one', () => {
    expect(typeChoicesOf({ 1: 'hidden', 2: 'otra', 3: null })).toEqual({ 1: 'hidden' });
    expect(typeChoicesOf(null)).toEqual({});
    expect(typeChoicesOf(['hidden'])).toEqual({});
  });
});

describe("JIRA's types", () => {
  it('are told apart by their level, whatever their name', () => {
    const epic = trackerTypeOf({ id: '1', name: 'Entregable', hierarchyLevel: 1 });
    const task = trackerTypeOf({ id: '2', name: 'Epic', hierarchyLevel: 0 });
    const subtask = trackerTypeOf({ id: '4', name: 'Subtarea', hierarchyLevel: -1 });
    const above = trackerTypeOf({ id: '5', name: 'Iniciativa', hierarchyLevel: 2 });

    expect([epic, task, subtask, above].map((t) => t.default)).toEqual(['project', 'issue', 'issue', 'hidden']);
    expect(above.options).toEqual(['hidden']);
  });

  it('are listed from the issues up', () => {
    const types = trackerTypesOf([
      { id: '5', name: 'Iniciativa', hierarchyLevel: 2 },
      { id: '1', name: 'Épico', hierarchyLevel: 1 },
      { id: '4', name: 'Subtarea', hierarchyLevel: -1 },
      { id: '2', name: 'Historia', hierarchyLevel: 0 },
      { id: '3', name: 'Tarea' },
    ]);

    expect(types.map((t) => t.name)).toEqual(['Historia', 'Tarea', 'Subtarea', 'Épico', 'Iniciativa']);
  });
});
