import { useEffect, useState } from 'react';
import { supportHere, turnOn } from '@apps/dashboard/src/lib/notices/device.js';
import { noteOffered, wasOffered } from '@apps/dashboard/src/lib/notices/offer.js';
import { setNotices, useNotices } from '@apps/dashboard/src/lib/notices/query.js';
import { Card } from '@ui/components/conversation/Card.js';
import { useSession, useShell } from '../hooks.js';

// The browser's notices (#1197), offered once in each browser and when they
// help: while an answer takes long.
const AFTER_MS = 20_000;

export function NoticeOffer() {
  const shell = useShell();
  const { me } = useSession();
  const [late, setLate] = useState(false);
  const [gone, setGone] = useState(() => wasOffered() || supportHere(me) !== 'ask');
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), AFTER_MS);

    return () => clearTimeout(timer);
  }, []);

  return gone || !late ? null : <Offer onDone={() => setGone(true)} toast={shell.toast} me={me} />;
}

function Offer({ me, toast, onDone }: { me: string; toast: (message: string) => void; onDone: () => void }) {
  const key = useNotices().data?.key;
  const [busy, setBusy] = useState(false);
  if (!key) return null;

  const close = () => {
    noteOffered();
    onDone();
  };
  const accept = async () => {
    setBusy(true);
    try {
      const view = await turnOn(me, key);
      if (view) setNotices(view);
      toast(view ? 'Avisos activados en este dispositivo.' : 'El navegador no dio permiso. Se puede activar después en Ajustes → Notificaciones.');
    } catch (error) {
      toast(`No se pudieron activar: ${(error as Error).message}`);
    }
    close();
  };

  return (
    <Card
      title="Avisos en este dispositivo"
      actions={
        <>
          <button type="button" className="btn-s primary" disabled={busy} onClick={() => void accept()}>
            Avisarme
          </button>
          <button type="button" className="btn-s" disabled={busy} onClick={close}>
            Ahora no
          </button>
        </>
      }
    >
      <p>Puede tardar unos minutos. Con los avisos activados, llega uno al terminar, aunque cierres el tablero.</p>
    </Card>
  );
}
