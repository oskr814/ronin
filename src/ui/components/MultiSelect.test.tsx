// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MultiSelect } from './MultiSelect.js';

const OPTIONS = [
  { value: 'tienda', on: true },
  { value: 'panel', on: false, detail: 'la cambia' },
];
const show = (given: Partial<Parameters<typeof MultiSelect>[0]> = {}) => {
  const onToggle = vi.fn();
  render(<MultiSelect id="apps" label="Aplicaciones" options={OPTIONS} onToggle={onToggle} {...given} />);

  return { onToggle, field: screen.getByRole('combobox') };
};
afterEach(cleanup);

describe('MultiSelect', () => {
  it('shows a chip for each one chosen, which its button takes out', () => {
    const { onToggle, field } = show();

    fireEvent.click(screen.getByRole('button', { name: 'Quitar tienda' }));

    expect(field.getAttribute('aria-label')).toBe('Aplicaciones: tienda');
    expect(onToggle).toHaveBeenCalledWith('tienda', false);
    expect(document.activeElement).toBe(field);
  });

  it('stays open while they are marked, with the mouse and the keys', () => {
    const { onToggle, field } = show();
    fireEvent.click(field);

    fireEvent.mouseDown(screen.getByRole('option', { name: /panel/ }));
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(onToggle.mock.calls).toEqual([
      ['panel', true],
      ['tienda', false],
    ]);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('Escape closes the list, and never reaches the page', () => {
    const page = vi.fn();
    document.addEventListener('keydown', page, true);
    const { field } = show();
    fireEvent.click(field);

    fireEvent.keyDown(field, { key: 'Escape' });
    const open = screen.queryByRole('listbox');
    fireEvent.keyDown(field, { key: 'Escape' });
    document.removeEventListener('keydown', page, true);

    expect(open).toBeNull();
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('only shows them when disabled', () => {
    const { field } = show({ disabled: true });

    fireEvent.click(field);

    expect(screen.queryByRole('button', { name: 'Quitar tienda' })).toBeNull();
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
