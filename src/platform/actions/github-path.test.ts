import { describe, expect, it } from 'vitest';
import { githubPath } from './github-path.js';

// Which paths of GitHub's API an agent may read (#1652): what a repository is
// made of, never how it's set up, nor another one by a trick of the path.

const REPO = '/repos/northwind/shoppingcart';

describe('the path of a GitHub read', () => {
  it.each([
    ['', ''],
    ['/pulls/27/files?per_page=100&page=2', '/pulls/27/files?per_page=100&page=2'],
    ['/issues/12/comments', '/issues/12/comments'],
    ['/contents/src/cart.ts?ref=envio', '/contents/src/cart.ts?ref=envio'],
    ['/contents/docs/gu%C3%ADa%20r%C3%A1pida.md', '/contents/docs/gu%C3%ADa%20r%C3%A1pida.md'],
    ['/git/trees/main?recursive=1', '/git/trees/main?recursive=1'],
    ['/compare/main...feat%2Fcupones', '/compare/main...feat%2Fcupones'],
    ['/actions/runs/9/jobs', '/actions/runs/9/jobs'],
    ['/branches/main', '/branches/main'],
  ])('takes %s', (given, rest) => {
    expect(githubPath(`${REPO}${given}`)).toEqual({ repo: 'northwind/shoppingcart', rest, log: false });
  });

  it('knows a log, whose text is masked', () => {
    expect(githubPath(`${REPO}/actions/jobs/9/logs`).log).toBe(true);
  });

  it.each([
    '/actions/secrets',
    '/actions/variables',
    '/actions/runners',
    '/actions/runs/9/logs',
    '/actions/organization-secrets',
    '/dependabot/secrets',
    '/environments',
    '/hooks',
    '/keys',
    '/collaborators',
    '/invitations',
    '/branches/main/protection',
    '/algo-nuevo',
  ])("refuses %s, which is how it's set up", (given) => {
    expect(() => githubPath(`${REPO}${given}`)).toThrow('desde aquí no se lee');
  });

  it.each([
    '/user',
    '/orgs/northwind/repos',
    '/search/code?q=clave',
    'https://api.github.com/repos/northwind/shoppingcart',
    '/repos/northwind',
    `${REPO}/../../contoso/payroll/issues`,
    `${REPO}/issues/..%2F..%2F..%2Fcontoso%2Fpayroll`,
    `${REPO}/%2e%2e/%2e%2e/contoso/payroll`,
    `${REPO}//hooks`,
    `${REPO}/contents/a%0d%0aHost:x`,
    `${REPO}/issues/%zz`,
    '/repos/..%2F..%2Fuser/x',
  ])('refuses %s, out of a repository', (given) => {
    expect(() => githubPath(given)).toThrow('la ruta va como en la API de GitHub');
  });

  it('refuses comparing with a fork', () => {
    expect(() => githubPath(`${REPO}/compare/main...contoso:main`)).toThrow('del mismo repositorio');
    expect(() => githubPath(`${REPO}/compare/main...contoso%3Amain`)).toThrow('del mismo repositorio');
  });
});
