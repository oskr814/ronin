// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { Reviewers } from './Reviewers.js';

const repo = (reviewers: Repo['reviewers']) => ({ repo: 'northwind/shoppingcart', reviewers }) as Repo;
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(() => {
  cleanup();
  resetShell();
});

describe('Reviewers', () => {
  it('only asks for the team until there is one, and is not there with Reviews off', () => {
    const save = vi.fn(async () => {});
    showPage(<Reviewers r={repo({ chosen: null, max: 4 })} save={save} />);

    change('Equipo que revisa', '@northwind/web');

    expect(save.mock.calls).toEqual([[{ reviewers: { team: '@northwind/web' } }]]);
    expect(screen.queryByLabelText('Reviews pendientes por persona')).toBeNull();
    cleanup();
    showPage(<Reviewers r={repo(null)} save={save} />);
    expect(screen.queryByText('Quién revisa')).toBeNull();
  });

  it('changes one thing keeping the others, and turns it off without a team', () => {
    const save = vi.fn(async () => {});
    const chosen = { team: 'web', max: 4, exclude: ['luis'] };
    showPage(<Reviewers r={repo({ chosen, max: 4 })} save={save} />);

    change('Reviews pendientes por persona', '2');
    change('No pedirle la review a', '@luis, carla');
    change('Equipo que revisa', '');

    expect(save.mock.calls).toEqual([
      [{ reviewers: { ...chosen, max: 2 } }],
      [{ reviewers: { ...chosen, exclude: ['luis', 'carla'] } }],
      [{ reviewers: null }],
    ]);
  });
});
