import { changeBrief, useBrief } from '@apps/dashboard/src/lib/brief.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { onCommit, Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// The person's brief of the workspace (#961): whether it comes, and when.
export function BriefSettings() {
  const shell = useShell();
  const change = useChange();
  const { data: brief } = useBrief();
  if (!brief?.can) return null;

  const save = (patch: Parameters<typeof changeBrief>[0]) =>
    change(async () => {
      await changeBrief(patch);
      shell.toast('Guardado.');
    });

  return (
    <Sec title="Resumen" lead="Lo que conviene mirar en este workspace, escrito en el chat cada mañana. Solo para ti.">
      <Row
        label="Cada mañana"
        desc="De lunes a viernes, hasta 3 puntos."
        ctl={<Switch on={brief.enabled} label="Resumen de la mañana" onToggle={() => void save({ enabled: !brief.enabled })} />}
      />
      {brief.enabled && (
        <Row
          sub
          label="Hora"
          ctl={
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
          }
        />
      )}
    </Sec>
  );
}
