import { dropRule, type FollowingView } from '@apps/dashboard/src/lib/brief.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

const day = (at: string) => new Date(at).toLocaleDateString('es', { day: 'numeric', month: 'long' });

// What they asked of it in the chat, each to take back.
export function Rules({ rules }: { rules: FollowingView['rules'] }) {
  const shell = useShell();
  const change = useChange();
  const drop = (id: string) =>
    change(async () => {
      await dropRule(id);
      shell.toast('Quitado.');
    });

  return (
    <Sec title="Lo que pediste" lead="Solo para ti. Se cambia desde el chat: «no me avises de…».">
      {rules.length ? (
        rules.map((rule) => (
          <Row
            key={rule.id}
            label={rule.text}
            desc={`Desde el ${day(rule.createdAt)}.`}
            ctl={
              <button type="button" className="btn-s" aria-label={`Quitar: ${rule.text}`} onClick={() => void drop(rule.id)}>
                Quitar
              </button>
            }
          />
        ))
      ) : (
        <p className="fw-none">Nada todavía.</p>
      )}
    </Sec>
  );
}
