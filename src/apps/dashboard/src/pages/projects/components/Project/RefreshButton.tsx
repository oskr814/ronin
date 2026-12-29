import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { refresh, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient, TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';

// Actualizar (#1617): the project and its issues, read from its tracker now,
// and then its page and the sidebar. If it doesn't answer, it says so and what
// was last read stays.
export function RefreshButton({ id }: { id: string }) {
  const shell = useShell();
  const [reading, setReading] = useState(false);

  const read = async () => {
    setReading(true);
    let said = 'Actualizado con lo que hay ahora.';
    let changed = true;
    try {
      await ok(client.api.projects[':n'].refresh.$post({ param: { n: id.replace('project:', '') }, json: {} }));
    } catch (error) {
      said = (error as Error).message;
      // Gone from its tracker: that's a change too.
      changed = error instanceof ApiError && error.status === 404;
    }
    if (changed)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project', id] }),
        queryClient.invalidateQueries({ queryKey: ['search'] }),
        queryClient.invalidateQueries({ queryKey: TRACKER_KEY }),
        refresh(),
      ]);

    setReading(false);
    shell.toast(said);
  };

  return (
    <button className="btn-s" disabled={reading} onClick={() => void read()}>
      {reading ? 'Actualizando…' : 'Actualizar'}
    </button>
  );
}
