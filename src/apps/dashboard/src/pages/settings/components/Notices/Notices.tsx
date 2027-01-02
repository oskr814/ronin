import { useNotices } from '@apps/dashboard/src/lib/notices/query.js';
import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import { Devices } from './Devices.js';
import { Hours } from './Hours.js';
import { Kinds } from './Kinds.js';

// Ajustes → Notificaciones (#1197): each person's own, on the browser and by email.
export function Notices({ d }: { d: Page }) {
  const { data: view, error } = useNotices();
  const mail = view?.mail;

  return (
    <>
      <h1>Notificaciones</h1>
      <p className="lead">
        Qué se te avisa y por dónde. Lo eliges tú: nadie más lo cambia.
        {mail?.to && (
          <>
            {' '}
            El correo va a <b>{mail.to}</b>.
          </>
        )}
      </p>
      {error && <div className="aj-note warn">No se pudieron leer los avisos: {error.message}</div>}
      {mail && !mail.to && (
        <div className="aj-note warn">
          <b>Sin correo.</b>{' '}
          {d.perfil.email ? 'La instalación no tiene uno desde el que enviarlos.' : 'Para recibirlos, un administrador lo agrega en Usuarios.'}
        </div>
      )}
      {view && (
        <>
          <Devices me={d.me.login} view={view} />
          <Kinds view={view} />
          <Hours view={view} />
        </>
      )}
      {mail && (
        <p className="aj-foot">
          Si nadie del equipo recibe por correo un aviso de un repositorio, va a <code>NOTIFY_TO</code>
          {d.notifyTo ? ` (${d.notifyTo})` : ''}, para que nunca se pierda.
        </p>
      )}
    </>
  );
}
