import { describe, expect, it } from 'vitest';
import type { GithubClient } from './client.js';
import { probeMain } from './main-branch.js';

// Which commit broke the main branch (#961), out of what GitHub answers. Invented commits.

const answering = (states: Array<string | null>) =>
  ({
    graphql: async () => ({
      repository: {
        defaultBranchRef: {
          name: 'main',
          target: {
            history: {
              nodes: states.map((state, i) => ({
                oid: `c${i}`,
                messageHeadline: `Cambio ${i}`,
                committedDate: `2026-12-16T1${9 - i}:00:00Z`,
                statusCheckRollup: state && { state },
              })),
            },
          },
        },
      },
    }),
  }) as unknown as GithubClient;

describe('the main branch’s checks', () => {
  it('fails since the first commit that failed after one that passed', async () => {
    // Act
    const main = await probeMain(answering(['PENDING', 'FAILURE', 'ERROR', null, 'SUCCESS', 'FAILURE']), 'northwind/shoppingcart');

    // Assert
    expect(main).toMatchObject({ branch: 'main', state: 'failing', since: { sha: 'c2' }, last: { sha: 'c1' } });
  });

  it('passes when the last one that ended did, and says nothing without checks', async () => {
    // Act
    const states = await Promise.all(
      [
        ['PENDING', 'SUCCESS', 'FAILURE'],
        [null, 'PENDING'],
        ['FAILURE', 'FAILURE'],
      ].map((s) => probeMain(answering(s), 'a/b')),
    );

    // Assert
    expect(states).toMatchObject([{ state: 'passing' }, { state: 'unknown' }, { state: 'failing', since: null }]);
  });
});
