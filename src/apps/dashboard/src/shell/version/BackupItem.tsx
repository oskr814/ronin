import { ago } from '@ui/time.js';
import { useBackupTrouble } from './query.js';

// The daily backup that failed or stopped, in the workspace's menu, as a
// version that failed: whoever isn't told finds out the day it's needed.
export function useBackupText(): { title: string; detail: string } | null {
  const backup = useBackupTrouble();
  if (!backup) return null;

  return {
    title: backup.state === 'failed' ? 'El respaldo falló' : 'No se hizo el respaldo',
    detail: backup.lastAt ? `El último, ${ago(backup.lastAt)}` : 'No hay ninguno',
  };
}

export function BackupItem({ go }: { go(): void }) {
  const says = useBackupText();
  if (!says) return null;

  return (
    <>
      <hr />
      <button role="menuitem" className="up-item failed" onClick={go}>
        <span className="lbl">
          <span>{says.title}</span>
          <small>{says.detail}</small>
        </span>
        <i className="up-mark" aria-hidden="true" />
      </button>
    </>
  );
}
