// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { Egress } from './Egress.js';

const seen = [{ host: 'cdn.example.org', runs: 3, lastLabel: 'implement #12', lastAt: new Date().toISOString() }];
const repo = { repo: 'acme/tienda', egress: { allowed: ['docs.example.com'], seen } } as unknown as Repo;

afterEach(() => {
  cleanup();
  resetShell();
});

describe('Egress', () => {
  it('allows a site the agents went to, one written by hand, and takes one out', () => {
    // Arrange
    const save = vi.fn(async () => {});
    showPage(<Egress r={repo} save={save} />);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Permitir cdn.example.org' }));
    fireEvent.change(screen.getByLabelText('Permitir un sitio'), { target: { value: ' *.example.net ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar docs.example.com' }));

    // Assert
    expect(screen.getByText(/Sin permitir · 3 corridas · la última, implement #12/)).toBeTruthy();
    expect(save.mock.calls).toEqual([
      [{ egressHosts: ['docs.example.com', 'cdn.example.org'] }],
      [{ egressHosts: ['docs.example.com', '*.example.net'] }],
      [{ egressHosts: [] }],
    ]);
  });
});
