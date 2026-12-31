import { describe, expect, it } from 'vitest';
import { dashboardWrite } from './dashboard-writes.js';

// What the chat's agent writes by the dashboard's paths (#1652): what the page
// has a button for goes on as that button, and a flow is never gone around.

const FINDING = '0b0f5a51-3c1e-4a55-9d0a-6a2c4f1f9e11';
const post = (path: string, body?: unknown) => dashboardWrite('POST', path, body);

describe('a write by the API', () => {
  it.each([
    ['comment', { on: 'pr', text: '@ana-qa, ¿lo revisas?' }, 'comment', { on: 'pr', body: '@ana-qa, ¿lo revisas?' }],
    ['edit', { on: 'pr', title: 'Cupones' }, 'edit-pr', { title: 'Cupones' }],
    ['edit', { on: 'issue', body: 'Con @ana-qa' }, 'edit-issue', { body: 'Con @ana-qa' }],
    ['decision', { decision: 'close', text: 'Otro enfoque' }, 'close-pr', { reason: 'Otro enfoque' }],
    ['decision', { decision: 'close' }, 'close-pr', {}],
    ['decision', { decision: 'draft' }, 'to-draft', {}],
    ['decision', { decision: 'ready' }, 'to-ready', {}],
    ['files/actions', { action: 'resolve', threadId: 'T1' }, 'resolve-thread', { thread: 'T1' }],
    ['files/actions', { action: 'submit', event: 'REQUEST_CHANGES', text: 'Falta un test' }, 'request-changes', { body: 'Falta un test' }],
  ])('goes on as the button of the page: %s %o', (what, body, action, input) => {
    expect(post(`/api/items/#27/${what}`, body)).toEqual({ kind: 'page', item: '#27', action, input });
  });

  it('takes an item as people write it, or by its id', () => {
    const items = ['northwind/shoppingcart#27', 'northwind%2Fshoppingcart%2327', 'PROJ-12', 'tienda/PROJ-12'].map(
      (item) => (post(`/api/items/${item}/comment`, { on: 'issue', text: 'Hola' }) as { item: string }).item,
    );

    expect(items).toEqual(['northwind/shoppingcart#27', 'northwind/shoppingcart#27', 'PROJ-12', 'tienda/PROJ-12']);
  });

  it('is only a call for the few that have no button to go by', () => {
    const made = [
      post(`/api/items/#27/files/findings/${FINDING}/resolve`),
      post('/api/projects/4/refresh'),
      dashboardWrite('PUT', '/api/follows', { item: '#27' }),
      dashboardWrite('DELETE', '/api/follows/#27', undefined),
    ];

    expect(made.map((write) => write.kind)).toEqual(['api', 'api', 'api', 'api']);
  });

  it.each([
    ['/api/items/#27/decision', { decision: 'approve' }, 'pr.approve'],
    ['/api/items/#27/decision', { decision: 'merge' }, 'pr.merge'],
    ['/api/items/#27/files/actions', { action: 'submit', event: 'APPROVE' }, 'pr.approve'],
    ['/api/items/#27/actions', { action: 'assign' }, 'work.delegate'],
    ['/api/items/#27/preview-vars', { vars: {} }, 'preview.vars'],
    ['/api/settings/users/persona', { role: 'admin' }, 'Ajustes'],
    ['/api/portal-admin/users', {}, 'Ajustes'],
    ['/api/deploys/tienda/publish', {}, 'despliegues'],
    ['/api/chat/actions/1/confirm', {}, 'no se escribe'],
    ['/api/spec/1/approve', {}, 'no se escribe'],
    ['/api/items/../settings/users', {}, 'no se escribe'],
    ['/api/projects/4/refresh/../../../settings', {}, 'no se escribe'],
  ])('refuses %s %o, saying what to use', (path, body, said) => {
    expect(() => post(path, body)).toThrow(said);
  });

  it('says what is wrong with what it sends', () => {
    expect(() => post('/api/items/#27/comment', { on: 'pr' })).toThrow('body.text');
    expect(() => post('/api/items/#27/edit', { on: 'issue' })).toThrow('falta qué cambiar');
    expect(() => post('/api/items/#27/edit', { on: 'issue', title: 'Uno\nDos' })).toThrow('una sola línea');
    expect(() => post('/api/items/#27/decision', { decision: 'close', text: 'Lo pidió @persona' })).toThrow('@');
    expect(() => post('/api/items/#27/comment', { on: 'pr', text: 'a'.repeat(4_001) })).toThrow('body.text');
  });
});
