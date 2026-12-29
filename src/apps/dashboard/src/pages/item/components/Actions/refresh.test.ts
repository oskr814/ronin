// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient, TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';
import { refreshFromSource } from './refresh.js';

const answer = (status: number, body: object) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
});

describe('Actualizar', () => {
  it("reads again the sidebar's list of the tracker, where the issue may not be any more", async () => {
    // Arrange
    answer(200, {});
    queryClient.setQueryData(TRACKER_KEY, { queues: [] });

    // Act
    const said = await refreshFromSource('tienda/SAN-30');

    // Assert
    expect(said).toBe('Actualizado con lo que hay ahora.');
    expect(queryClient.getQueryState(TRACKER_KEY)?.isInvalidated).toBe(true);
  });

  it('leaves the list as it was when it could not be read', async () => {
    // Arrange
    answer(502, { error: 'HTTP 502' });
    queryClient.setQueryData(TRACKER_KEY, { queues: [] });

    // Act
    const said = await refreshFromSource('tienda/SAN-30');

    // Assert
    expect(said).toBe('No se pudo actualizar: HTTP 502');
    expect(queryClient.getQueryState(TRACKER_KEY)?.isInvalidated).toBe(false);
  });
});
