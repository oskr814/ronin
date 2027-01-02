import { changeBrief, type BriefView } from '@apps/dashboard/src/lib/brief.js';
import { useOnePerson } from '@apps/dashboard/src/lib/install.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { onCommit, Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// The person's own brief: whether it comes, when, and what comes during the day.
export function Mine({ brief, mailTo }: { brief: BriefView; mailTo: string | null }) {
  const shell = useShell();
  const change = useChange();
  // Their own computer, which may sleep.
  const onePerson = useOnePerson();
  const save = (patch: Parameters<typeof changeBrief>[0]) =>
    change(async () => {
      await changeBrief(patch);
      shell.toast('Guardado.');
    });

  return (
    <Sec title="Tu resumen" lead="Solo para ti. Llega al chat.">
      <Row
        label="Cada mañana"
        desc={`De lunes a viernes, hasta 3 puntos.${onePerson ? ' Si la computadora está en reposo, llega al despertar.' : ''}`}
        ctl={
          <>
            {brief.enabled && (
              <input
                key={brief.at}
                className="aj-in"
                type="time"
                required
                defaultValue={brief.at}
                aria-label="Hora del resumen"
                ref={onCommit((el: HTMLInputElement) => {
                  if (el.value) void save({ at: el.value });
                })}
              />
            )}
            <Switch on={brief.enabled} label="Resumen de la mañana" onToggle={() => void save({ enabled: !brief.enabled })} />
          </>
        }
      />
      {brief.enabled && (
        <Row
          label="Avisar lo urgente en el momento"
          desc="Un error que de pronto afecta a muchas personas, una alerta crítica o la rama principal rota. Hasta las 20:00."
          ctl={<Switch on={brief.urgent} label="Avisar lo urgente" onToggle={() => void save({ urgent: !brief.urgent })} />}
        />
      )}
      {brief.enabled && mailTo && (
        <Row
          label="También por correo"
          desc={`A ${mailTo}. Sin novedades, no se envía.`}
          ctl={<Switch on={brief.mail} label="También por correo" onToggle={() => void save({ mail: !brief.mail })} />}
        />
      )}
    </Sec>
  );
}
