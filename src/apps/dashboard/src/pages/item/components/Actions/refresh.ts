import { client, ok } from '@apps/dashboard/src/api.js';
import { reread } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient, TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// Actualizar (#1293): ronin reads the issue and its pull request again, now.
// The sidebar's list of its tracker too: it may not be there any more.
// Without a dialog: it writes nothing anywhere. Returns what to say.
export async function refreshFromSource(id: string): Promise<string> {
  try {
    await ok(client.api.items[':id'].actions.$post({ param: itemParam(id), json: { action: 'refresh' } }));
    await Promise.all([reread(id), queryClient.invalidateQueries({ queryKey: TRACKER_KEY })]);

    return 'Actualizado con lo que hay ahora.';
  } catch (error) {
    return `No se pudo actualizar: ${(error as Error).message}`;
  }
}
