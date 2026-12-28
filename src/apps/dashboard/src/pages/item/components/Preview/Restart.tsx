import { useState } from 'react';
import { client, ok, type ItemCommand } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { loadRuns } from '@apps/dashboard/src/shell/state.js';

// The services that stayed down, started again (#1564): under what the panel
// says of them. `last`: the last time it was asked.
export function Restart({ item, count, last }: { item: string; count: number; last: ItemCommand | undefined }) {
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const going = busy || last?.status === 'queued' || last?.status === 'running';
  const failed = !going && last?.status === 'failed' ? (last.error ?? last.messages.at(-1)?.text ?? '').split('\n')[0]!.replaceAll('`', '') : null;

  const restart = async () => {
    setBusy(true);
    try {
      await ok(client.api.items[':id']['preview-restart'].$post({ param: { id: encodeURIComponent(item) } }));
      await loadRuns(item);
    } catch (error) {
      shell.toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {failed && (
        <p className="pvt-note bad" role="alert">
          {failed}
        </p>
      )}
      <div>
        <button type="button" className="btn-s primary" disabled={going} onClick={() => void restart()}>
          {going ? 'Reiniciando…' : count > 1 ? 'Reiniciar los servicios' : 'Reiniciar el servicio'}
        </button>
      </div>
    </>
  );
}
