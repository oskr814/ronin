import { expect, it } from 'vitest';
import { JiraClient, type JiraTransport } from './client.js';
import { assignablePerson, findAssignable, peopleOfAccounts } from './people.js';

const person = (accountId: string, displayName: string, more = {}) => ({ accountId, displayName, active: true, accountType: 'atlassian', ...more });

function jira(answer: (url: URL) => unknown) {
  const asked: URL[] = [];
  const transport: JiraTransport = async (_method, path) => {
    const url = new URL(path, 'https://northwind.atlassian.net');
    asked.push(url);
    return { status: 200, headers: { get: () => null }, body: answer(url) };
  };

  return { client: new JiraClient(transport), asked };
}

it('finds who the project can assign by name in one read, up to the most asked for, however many there are', async () => {
  const everyone = Array.from({ length: 1000 }, (_, i) => person(`a${i}`, `Ana ${String(i).padStart(4, '0')}`));
  const { client, asked } = jira((url) => everyone.slice(0, Number(url.searchParams.get('maxResults'))));

  const people = await findAssignable(client, 'APP', 'ana & co', 20);

  expect(people).toHaveLength(20);
  expect(asked).toHaveLength(1);
  expect(Object.fromEntries(asked[0]!.searchParams)).toEqual({ project: 'APP', query: 'ana & co', maxResults: '100' });
});

it('leaves out the applications and who left, by name', async () => {
  const { client } = jira(() => [
    person('a2', 'Luis'),
    person('app', 'Un bot', { accountType: 'app' }),
    person('a3', 'Quien se fue', { active: false }),
    person('a1', 'Ana'),
  ]);

  const people = await findAssignable(client, 'APP', 'a', 20);

  expect(people).toEqual([
    { id: 'a1', name: 'Ana' },
    { id: 'a2', name: 'Luis' },
  ]);
});

it('checks one account alone', async () => {
  const { client, asked } = jira((url) => (url.searchParams.get('accountId') === 'a1' ? [person('a1', 'Ana')] : []));

  const found = await assignablePerson(client, 'APP', 'a1');
  const stranger = await assignablePerson(client, 'APP', 'a9');

  expect(found).toEqual({ id: 'a1', name: 'Ana' });
  expect(stranger).toBeNull();
  expect(asked.map((url) => url.searchParams.get('accountId'))).toEqual(['a1', 'a9']);
});

it('names accounts by batches', async () => {
  const { client, asked } = jira((url) => ({ values: url.searchParams.getAll('accountId').map((id) => person(id, `Persona ${id}`)) }));

  const people = await peopleOfAccounts(
    client,
    Array.from({ length: 60 }, (_, i) => `a${i}`),
  );

  expect(people).toHaveLength(60);
  expect(asked.map((url) => url.searchParams.getAll('accountId').length)).toEqual([50, 10]);
});
