import { describe, expect, it } from 'vitest';
import { validateAction, type RunScope } from './catalog.js';
import { githubWrite } from './github-write.js';

// What the chat's agent may write of GitHub by its API's paths (#1652).

const REPO = '/repos/northwind/shoppingcart';

describe('a write of GitHub', () => {
  it.each([
    ['POST', '/issues/27/labels', { labels: ['bug'] }, 27],
    ['DELETE', '/issues/27/labels/por%20revisar', undefined, 27],
    ['POST', '/issues/27/assignees', { assignees: ['ana-dev'] }, 27],
    ['PATCH', '/issues/27', { milestone: 3 }, 27],
    ['PATCH', '/issues/27', { state: 'open' }, 27],
    ['POST', '/issues/comments/9/reactions', { content: '+1' }, null],
    ['POST', '/milestones', { title: 'Enero' }, null],
  ])('does %s %s', (method, path, body, number) => {
    const write = githubWrite(method, `${REPO}${path}`, body);

    expect(write).toMatchObject({ repo: 'northwind/shoppingcart', rest: path, number });
    expect(write.did).not.toBe('');
  });

  it.each([
    ['PUT', '/pulls/27/merge', {}, 'pr.merge'],
    ['POST', '/pulls/27/reviews', { event: 'APPROVE' }, 'pr.approve'],
    ['POST', '/issues', { title: 'Uno' }, 'issues.create'],
    ['POST', '/issues/27/comments', { body: 'Hola' }, '/comment'],
    ['PATCH', '/issues/27', { title: 'Otro' }, '/edit'],
    ['PATCH', '/issues/27', { state: 'closed' }, 'item.act'],
    ['PATCH', '/pulls/27', { base: 'main' }, '/edit'],
    ['PUT', '/contents/README.md', { content: '' }, 'el código no se cambia'],
    ['PATCH', '/git/refs/heads/main', { sha: 'abc' }, 'el código no se cambia'],
    ['POST', '/actions/workflows/ci.yml/dispatches', { ref: 'main' }, 'un workflow no se lanza'],
    ['PUT', '/collaborators/ana-dev', {}, 'no se escribe eso'],
    ['POST', '/hooks', {}, 'no se escribe eso'],
    ['DELETE', '/labels/bug', {}, 'no se escribe eso'],
    ['POST', '/releases', {}, 'no se escribe eso'],
    ['PUT', '/branches/main/protection', {}, 'el código no se cambia'],
    ['POST', '/issues/27/labels', { labels: ['ronin:blocked'] }, 'etiquetas de ronin'],
    ['DELETE', '/issues/27/labels/ronin%3Ablocked', undefined, 'etiquetas de ronin'],
    ['PATCH', '/labels/bug', { new_name: 'ronin:x' }, 'etiquetas de ronin'],
    ['POST', '/issues/27/labels', {}, 'falta labels'],
    ['POST', '/issues/27/labels?per_page=1', { labels: ['bug'] }, 'no se escribe eso'],
  ])('refuses %s %s, saying what to use', (method, path, body, said) => {
    expect(() => githubWrite(method, `${REPO}${path}`, body)).toThrow(said);
  });

  it('stays in the repository it names', () => {
    expect(() => githubWrite('POST', `${REPO}/../otro/issues/27/labels`, { labels: ['bug'] })).toThrow();
    expect(() => githubWrite('POST', '/user/repos', { name: 'x' })).toThrow();
  });

  it('is only of the chat: a run reads', async () => {
    const run: RunScope = { threads: [], triggers: [], allowed: ['github'] };
    const input = { method: 'POST', path: `${REPO}/issues/27/labels`, body: { labels: ['bug'] } };

    await expect(validateAction(run, 'github', input)).rejects.toThrow('esta corrida solo lee');
    await expect(validateAction({ ...run, chat: true }, 'github', input)).resolves.toMatchObject({ name: 'github' });
  });

  it('takes no credential out', async () => {
    const chat: RunScope = { threads: [], triggers: [], allowed: ['github'], chat: true };
    const body = { title: 'Enero', description: `ghp_${'a'.repeat(30)}` };

    await expect(validateAction(chat, 'github', { method: 'POST', path: `${REPO}/milestones`, body })).rejects.toThrow('credencial');
  });
});
