// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RunActions } from './RunAction.js';

afterEach(cleanup);

describe('what a run did outside', () => {
  it('lists what it did with its link and what was refused, and counts what it read', () => {
    render(
      <RunActions
        by="ana-dev"
        lines={[
          { type: 'text', text: 'Voy a abrir el issue' },
          { type: 'action', name: 'issue.read', outcome: 'ok', reads: true, about: '#7' },
          { type: 'action', name: 'issue.create', outcome: 'ok', about: 'Cupones vencidos', url: 'https://github.com/northwind/shoppingcart/issues/42' },
          { type: 'action', name: 'git.push', outcome: 'refused', error: 'no hay nada que subir' },
        ]}
      />,
    );

    expect(screen.getByRole('link', { name: 'Cupones vencidos' }).getAttribute('href')).toBe('https://github.com/northwind/shoppingcart/issues/42');
    expect(screen.getByText('Rechazado: git.push (no hay nada que subir)')).toBeTruthy();
    expect(screen.getByText('Además, una lectura')).toBeTruthy();
    expect(screen.queryByText(/issue.read/)).toBeNull();
    expect(screen.getByText('A pedido de ana-dev')).toBeTruthy();
  });

  it('is not there when it only read', () => {
    const { container } = render(<RunActions lines={[{ type: 'action', name: 'issue.read', outcome: 'ok', reads: true }]} />);

    expect(container.innerHTML).toBe('');
  });
});
