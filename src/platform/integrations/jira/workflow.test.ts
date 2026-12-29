import { describe, expect, it } from 'vitest';
import type { StateMap } from '../contract/states.js';
import type { ExternalRef } from '../contract/common.js';
import { expectIntegrationError } from '../contract-tests/common.js';
import { JiraClient } from './client.js';
import { JiraIssues } from './issues.js';
import { JiraSimulator } from './simulator.js';

// The project's statuses for Ajustes, and ronin's states moved by the
// connection's mapping of them (#1022).

const PROJECT = 'APP';

async function setup(opts: { canceled?: boolean } = {}) {
  const sim = new JiraSimulator(opts);
  sim.addProject(PROJECT);
  const qa = sim.addStatus('QA', 'indeterminate', ['2']);
  const hold = sim.addStatus('En espera', 'indeterminate');
  const settings: { states?: StateMap } = {};
  const issues = await JiraIssues.connect({
    connectionId: 'conn-jira',
    client: new JiraClient(sim.transport),
    site: sim.site,
    project: PROJECT,
    profile: 'personal',
    settings: async () => settings,
  });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-jira', kind: 'work', id });
  const open = () => ref(sim.createIssue(PROJECT, { summary: 'Un trabajo' }).id);
  const id = (name: string) => sim.statusNamed(name).id;

  return { sim, issues, settings, open, id, qa, hold };
}

describe('JIRA states by mapping (#1022)', () => {
  it("lists the standard types' statuses with the types that have each, and suggests what ronin does on its own", async () => {
    const { issues, id, qa } = await setup({ canceled: true });

    const read = await issues.statuses();

    expect(read.statuses.find((s) => s.id === qa.id)).toEqual({ id: qa.id, name: 'QA', category: 'indeterminate', types: ['Historia'] });
    expect(read.statuses.find((s) => s.name === 'En curso')?.types).toEqual(['Historia', 'Tarea', 'Epic']);
    expect(read.suggested).toEqual({
      new: [id('Tareas por hacer')],
      ready: [id('Tareas por hacer')],
      in_progress: [id('En curso'), qa.id, id('En espera')],
      in_review: [id('En revisión')],
      done: [id('Finalizada')],
      discarded: [id('Cancelada')],
    });
  });

  it('moves to the destination, and leaves a work in any status of the row where it is', async () => {
    const { sim, issues, settings, open, id, hold } = await setup();
    settings.states = { in_progress: [id('En curso'), hold.id], in_review: [id('En revisión')] };
    const a = open();
    const b = open();
    sim.edit(b.id, { statusId: hold.id });

    await issues.reflectState(a, { state: 'in_progress', blocked: false });
    await issues.reflectState(b, { state: 'in_progress', blocked: false });

    expect(sim.statusOf(a.id).name).toBe('En curso');
    expect(sim.statusOf(b.id).name).toBe('En espera');
  });

  it("goes to the first status of the row its workflow reaches, and in review to in progress's without one", async () => {
    const { sim, issues, settings, open, id, qa } = await setup();
    settings.states = { in_progress: [id('En curso')], in_review: [qa.id, id('En revisión')] };
    const a = open();
    const b = open();
    sim.forbidden.add('Tareas por hacer → QA');
    sim.forbidden.add('Tareas por hacer → En revisión');

    await issues.reflectState(a, { state: 'in_review', blocked: false });
    sim.forbidden.clear();
    sim.forbidden.add('Tareas por hacer → QA');
    await issues.reflectState(b, { state: 'in_review', blocked: false });

    expect(sim.statusOf(a.id).name).toBe('En curso');
    expect(sim.statusOf(b.id).name).toBe('En revisión');
  });

  it("discards without a status of its own to done's, with the label; with one, without it", async () => {
    const { sim, issues, settings, open, id } = await setup({ canceled: true });
    settings.states = { done: [id('Finalizada')], discarded: [] };
    const a = open();
    const b = open();

    await issues.reflectState(a, { state: 'discarded', blocked: false });
    settings.states = { done: [id('Finalizada')], discarded: [id('Cancelada')] };
    const plain = await JiraIssues.connect({
      connectionId: 'conn-jira',
      client: new JiraClient(sim.transport),
      site: sim.site,
      project: PROJECT,
      profile: 'personal',
      settings: async () => settings,
    });
    await plain.reflectState(b, { state: 'discarded', blocked: false });

    expect(sim.statusOf(a.id).name).toBe('Finalizada');
    expect(sim.issues.get(a.id)!.labels).toEqual(['ronin:discarded']);
    expect((await issues.get(a)).closedReason).toBe('not_planned');
    expect(sim.statusOf(b.id).name).toBe('Cancelada');
    expect(sim.issues.get(b.id)!.labels).toEqual([]);
    expect((await plain.get(b)).closedReason).toBe('not_planned');
  });

  it('leaves a new work where it is with an empty row, and blocks a state whose row it can not reach', async () => {
    const { sim, issues, settings, open, id } = await setup();
    settings.states = { new: [], ready: [id('Tareas por hacer')], in_progress: [id('En curso')] };
    const a = open();
    sim.edit(a.id, { statusId: id('En curso') });
    const b = open();
    sim.forbidden.add('Tareas por hacer → En curso');

    await issues.reflectState(a, { state: 'new', blocked: false });

    expect(sim.statusOf(a.id).name).toBe('En curso');
    await expectIntegrationError(issues.reflectState(b, { state: 'in_progress', blocked: false }), 'no_transition');
    await expectIntegrationError(issues.reflectState(b, { state: 'done', blocked: false }), 'no_transition');
  });

  it("advances a merged work to done's destination, not one step (#945)", async () => {
    const { sim, issues, settings, open, id } = await setup();
    settings.states = { done: [id('Finalizada')] };
    const a = open();

    const to = await issues.advance(a);

    expect(to).toBe('Finalizada');
    expect(sim.statusOf(a.id).name).toBe('Finalizada');
    expect(await issues.advance(a)).toBeNull();
  });

  it("lists the statuses only the epics' workflow has, after the others, to map them (#1617)", async () => {
    // Arrange
    const { sim, issues } = await setup();
    const dropped = sim.addStatus('Descartado', 'new', ['1']);

    // Act
    const read = await issues.statuses();

    // Assert
    expect(read.statuses.at(-1)).toEqual({ id: dropped.id, name: 'Descartado', category: 'new', types: ['Epic'] });
    expect(read.suggested.discarded).toEqual([dropped.id]);
    expect(read.suggested.new).not.toContain(dropped.id);
  });

  it('gives as closed one in a status of the discarded row, whatever its category, unless another row has it too (#1617)', async () => {
    // Arrange
    const { sim, issues, settings, open, id, hold } = await setup();
    settings.states = { new: [id('Tareas por hacer')], discarded: [hold.id, id('Tareas por hacer')] };
    const a = open();
    const b = open();
    sim.edit(a.id, { statusId: hold.id });

    // Act
    const [dropped, waiting] = [await issues.get(a), await issues.get(b)];
    await issues.reflectState(a, { state: 'in_progress', blocked: false });

    // Assert
    expect([dropped.status, dropped.closedReason]).toEqual(['closed', 'not_planned']);
    expect([waiting.status, waiting.closedReason]).toEqual(['open', null]);
    expect(sim.statusOf(a.id).name).toBe('En espera');
  });

  it('gives by its name one discarded outside of done, but not one a review sent back, and lists neither as open work (#1617)', async () => {
    // Arrange
    const { sim, issues, open } = await setup();
    const [dropped, back] = [sim.addStatus('Descartado', 'new'), sim.addStatus('Rechazado', 'indeterminate')];
    const [a, b] = [open(), open()];
    sim.edit(a.id, { statusId: dropped.id, assignee: sim.viewer });
    sim.edit(b.id, { statusId: back.id, assignee: sim.viewer });

    // Act
    const read = [await issues.get(a), await issues.get(b)];

    // Assert
    expect(read.map((w) => w.closedReason)).toEqual(['not_planned', null]);
    expect((await issues.assigned()).map((w) => w.ref.id)).toEqual([b.id]);
    expect((await issues.openWorks()).map((w) => w.ref.id)).toEqual([b.id]);
    expect(await issues.advance(a)).toBeNull();
    expect(await issues.close(a, 'completed', null)).toBe(false);
  });
});
