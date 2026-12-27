import { Command } from '@apps/dashboard/src/lib/Command.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { useVersion, type Backup as BackupData } from '@apps/dashboard/src/shell/version/query.js';
import { ago, useNow } from '@ui/time.js';

// Instalación → Respaldos: whether there's one every day and how the last
// one went. They're made on the server (scripts/backup.sh).

const WHY: Record<string, string> = {
  key: 'Falta BACKUP_AGE_RECIPIENTS en .env, la clave con la que se cifra.',
  age: 'Falta age, el programa que cifra, en el servidor.',
  folder: 'No se pudo escribir en la carpeta de los respaldos.',
  space: 'No queda espacio en el disco del servidor.',
  docker: 'El servidor no pudo usar Docker: puede estar apagado, o faltarle permiso a quien respalda.',
  database: 'No se pudo copiar la base.',
  files: 'No se pudieron copiar los archivos.',
  interrupted: 'Se cortó antes de terminar.',
};

const TITLE: Record<BackupData['state'], string> = {
  none: 'No hay ningún respaldo',
  done: 'Respaldada',
  failed: 'El último respaldo falló',
  late: 'No se hizo el respaldo de cada día',
};

function InServer({ code }: { code: string }) {
  return (
    <div className="up-cmd">
      <small>En el servidor, desde la carpeta de la instalación:</small>
      <Command code={code} />
    </div>
  );
}

function Last({ backup }: { backup: BackupData }) {
  const now = useNow();
  const good = backup.state === 'done';
  const last = backup.lastAt ? `El último que salió bien, ${ago(backup.lastAt, now)}.` : 'No se sabe de ninguno que haya salido bien.';
  const why = backup.state === 'failed' ? `${WHY[backup.reason] ?? 'Algo falló al respaldar.'} ` : '';

  return (
    <Row
      label={
        <>
          <span className={good ? 'ok-t' : 'conn-warn'}>●</span> {TITLE[backup.state]}
        </>
      }
      desc={
        <>
          {why}
          {last}
          {backup.daily && !good ? (
            <>
              {' '}
              El detalle está en la carpeta de la instalación, en <code>backup.log</code>.
            </>
          ) : null}
        </>
      }
      wide={backup.daily && !good ? <InServer code="scripts/backup.sh" /> : null}
    />
  );
}

export function Backup() {
  const { data } = useVersion();
  const backup = data?.backup;
  if (!backup) return null;

  return (
    <Sec
      title="Respaldos"
      lead="La base, los archivos y .env, cifrados. Quedan en el disco del servidor: conviene copiarlos a otra máquina, porque si esa se pierde, se pierden con ella."
    >
      <Last backup={backup} />
      <Row
        label="Uno cada día"
        desc={
          backup.daily
            ? `A las ${backup.daily}, hora del servidor. Se quita con scripts/backup.sh disable.`
            : 'Lo hace un servicio del servidor. Antes hace falta la clave con la que se cifran, en BACKUP_AGE_RECIPIENTS.'
        }
        ctl={backup.daily ? <span className="ok-t">● Habilitado</span> : <span className="m">○ Sin habilitar</span>}
        wide={backup.daily ? null : <InServer code="scripts/backup.sh enable" />}
      />
    </Sec>
  );
}
