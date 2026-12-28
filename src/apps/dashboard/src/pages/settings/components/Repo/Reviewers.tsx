import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { useCommonWords } from '@apps/dashboard/src/shell/hooks.js';

// Who reviews what the agent opens in the repo: a person of the team chosen
// here. Without a team, nobody is asked, and the rest isn't shown.
export function Reviewers({ r, save }: { r: Repo; save: (body: Record<string, unknown>) => Promise<void> }) {
  const w = useCommonWords();
  if (!r.reviewers) return null;

  const { chosen, max } = r.reviewers;
  const put = (change: Record<string, unknown>) => void save({ reviewers: { ...chosen, ...change } });
  const names = (text: string) => text.split(/[\s,]+/).flatMap((name) => name.replace(/^@/, '') || []);

  return (
    <Sec
      title="Quién revisa"
      lead={`Al abrir ${w.change.a}, el agente le pide la review a una persona del equipo: la que tiene menos pendientes. Si el código tiene dueños (CODEOWNERS), van primero.`}
    >
      <Row
        label="Equipo"
        desc="El de la organización en GitHub, como sale en su dirección. Vacío: no se le pide a nadie."
        ctl={
          <input
            className="aj-in mono"
            data-ajreviewers="team"
            defaultValue={chosen?.team ?? ''}
            placeholder="ninguno"
            aria-label="Equipo que revisa"
            ref={onCommit((el) => (el.value.trim() ? put({ team: el.value }) : void save({ reviewers: null })))}
          />
        }
      />
      {chosen && (
        <>
          <Row
            label="Reviews pendientes por persona"
            desc="A quien ya tiene esta cantidad no se le pide otra. Si todo el equipo llegó, queda sin asignar."
            ctl={
              <input
                className="aj-num"
                type="number"
                min="1"
                max="20"
                step="1"
                data-ajreviewers="max"
                defaultValue={chosen.max}
                placeholder={String(max)}
                aria-label="Reviews pendientes por persona"
                ref={onCommit((el) => put({ max: el.value.trim() ? Number(el.value) : max }))}
              />
            }
          />
          <Row
            label="No pedirle a"
            desc="Usuarios de GitHub, separados por comas: quien está de vacaciones o no revisa."
            ctl={
              <input
                className="aj-in mono"
                data-ajreviewers="exclude"
                defaultValue={chosen.exclude.join(', ')}
                placeholder="nadie"
                aria-label="No pedirle la review a"
                ref={onCommit((el) => put({ exclude: names(el.value) }))}
              />
            }
          />
        </>
      )}
    </Sec>
  );
}
