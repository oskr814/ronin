import { useState } from 'react';
import { changeBrief, openBrief, useBrief } from '@apps/dashboard/src/lib/brief.js';
import { ActionIcon } from '@ui/components/conversation/ActionIcon.js';
import { Card } from '@ui/components/conversation/Card.js';
import { useShell } from '../hooks.js';

// The morning's brief (#961), offered where the workspace's chat starts,
// until the person turns it on or says not now.
export function BriefOffer() {
  const shell = useShell();
  const { data: brief } = useBrief();
  const [at, setAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!brief?.can || brief.enabled || brief.dismissed) return null;

  const save = async (patch: Parameters<typeof changeBrief>[0]) => {
    setBusy(true);
    try {
      const now = await changeBrief(patch);
      if (now.enabled && now.conversation) openBrief(now.conversation);
      else shell.toast('Se puede activar después en Seguimiento.');
    } catch (e) {
      shell.toast(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      className="bf-offer"
      icon={<ActionIcon actions={['brief']} />}
      title="Un resumen cada mañana"
      actions={
        <>
          <button type="button" className="btn-s primary" disabled={busy} onClick={() => void save({ enabled: true, at: at || brief.at })}>
            Activar
          </button>
          <button type="button" className="btn-s" disabled={busy} onClick={() => void save({ dismissed: true })}>
            Ahora no
          </button>
        </>
      }
    >
      <p>
        Hasta 3 puntos con lo que conviene mirar: errores nuevos, builds que fallan y trabajo detenido. Si algo amerita un issue, llega escrito para decidirlo.
        Durante el día, solo un aviso si algo es urgente.
      </p>
      <label className="bf-at">
        De lunes a viernes, a las
        <input className="aj-in" type="time" required value={at ?? brief.at} onChange={(e) => setAt(e.target.value)} aria-label="Hora del resumen" />
      </label>
    </Card>
  );
}
