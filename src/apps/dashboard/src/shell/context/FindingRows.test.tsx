// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const chat = vi.hoisted(() => ({ showFinding: vi.fn() }));
vi.mock('@apps/dashboard/src/pages/item/files/findings/chat.js', () => chat);

const { FindingRows } = await import('./FindingRows.js');

describe('the findings a card published', () => {
  afterEach(cleanup);

  it('says each one with where it is, and a click goes to its line in Archivos', () => {
    // Arrange
    render(<FindingRows item="northwind/shoppingcart#7" findings={[{ id: 'f1', kind: 'bug', title: 'El envío', path: 'src/cart.ts', line: 3 }]} />);

    // Act
    fireEvent.click(screen.getByRole('button', { name: /El envío.*cart\.ts:3/ }));

    // Assert
    expect(chat.showFinding).toHaveBeenCalledWith('northwind/shoppingcart#7', 'f1');
  });
});
