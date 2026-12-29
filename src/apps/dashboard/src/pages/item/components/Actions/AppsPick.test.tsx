// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppsPick } from './AppsPick.js';

const APPS = [{ name: 'tienda', needs: ['api'], why: 'la cambia el pull request' }, { name: 'panel', needs: ['api'] }, { name: 'api' }];
afterEach(cleanup);

describe('AppsPick', () => {
  it('has a chip only for the chosen ones, and says under them what comes along', () => {
    render(<AppsPick apps={APPS} chosen={['tienda']} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('combobox'));

    expect(screen.getAllByRole('button', { name: /^Quitar/ })).toHaveLength(1);
    expect(screen.getByText('También levanta api')).toBeTruthy();
    expect(screen.getByTitle('Dependencia de tienda')).toBeTruthy();
    expect(screen.getByRole('option', { name: /^api/ }).getAttribute('aria-selected')).toBe('false');
  });

  it('adds one, and asks for one when there is none', () => {
    const onChange = vi.fn();
    render(<AppsPick apps={APPS} chosen={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));

    fireEvent.mouseDown(screen.getByRole('option', { name: /^panel/ }));

    expect(onChange).toHaveBeenCalledWith(['panel']);
    expect(screen.getByText('Falta elegir al menos una.')).toBeTruthy();
  });
});
