import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { refresh, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { Mark } from '@apps/dashboard/src/lib/ReviewMark.js';
import { noteReminded, type FollowUp } from '@apps/dashboard/src/pages/reviews/follow-up.js';
import { since } from '@ui/time.js';

// Following up on several pull requests at once: each one is chosen or not,
// and all of them go together. One that couldn't be sent stays, with why.

const BADGE = {
  remind: { label: 'Se enviará un recordatorio', d: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0' },
  'ask-again': { label: 'Se volverá a pedir la review', d: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4' },
} as const;

const Badge = ({ decision }: { decision: FollowUp['decision'] }) => (
  <span className="fu-badge" title={BADGE[decision].label}>
    <svg viewBox="0 0 24 24" role="img" aria-label={BADGE[decision].label}>
      <path d={BADGE[decision].d} />
    </svg>
  </span>
);

interface StepProps {
  step: FollowUp;
  on: boolean;
  error: string | undefined;
  busy: boolean;
  now: number;
  onToggle: () => void;
}

function Step({ step, on, error, busy, now, onToggle }: StepProps) {
  const words = useWords()(step.r.repo).change;

  return (
    <button className="arow fu-step" role="checkbox" aria-checked={on} disabled={busy} onClick={onToggle}>
      <Mark icon={step.icon} tone={step.icon === 'changes' ? 'crit' : 'warn'} />
      <span className="t">{step.r.title}</span>
      <span className="w">{since(now - Date.parse(step.r.since))}</span>
      <span className="s">
        {words.ref(step.r.number)} · {step.text}
      </span>
      {error ? <span className="s bad">{error}</span> : step.why && !on && <span className="s">No está marcado: {step.why}.</span>}
      {on && <Badge decision={step.decision} />}
    </button>
  );
}

export function FollowUpDialog({ steps: given, now, onClose }: { steps: FollowUp[]; now: number; onClose: () => void }) {
  const shell = useShell();
  // As they were on opening: a new read of the list doesn't move them under the finger.
  const [steps, setSteps] = useState(given);
  const [chosen, setChosen] = useState(() => new Set(given.filter((s) => s.on).map((s) => s.r.id)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);

  const close = () => {
    if (!sending) onClose();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };

  const send = async () => {
    setSending(true);
    const going = steps.filter((s) => chosen.has(s.r.id));
    const failed: Record<string, string> = {};
    let expired: ApiError | undefined;
    await Promise.all(
      going.map(async ({ r, decision }) => {
        try {
          await ok(client.api.items[':id'].decision.$post({ param: itemParam(r.id), json: { decision } }));
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) expired = e;
          failed[r.id] = (e as Error).message;
        }
      }),
    );
    const sent = going.filter((s) => !(s.r.id in failed));
    noteReminded(
      sent.filter((s) => s.decision === 'remind').map((s) => s.r.id),
      Date.now(),
    );
    setSending(false);
    if (expired) return shell.unauthorized(expired.message);

    void refresh();
    if (sent.length) shell.toast(sent.length === 1 ? 'Se envió 1 acción.' : `Se enviaron ${sent.length} acciones.`);
    if (!Object.keys(failed).length) return onClose();

    setSteps(steps.filter((s) => !sent.includes(s)));
    setChosen(new Set(Object.keys(failed)));
    setErrors(failed);
  };

  const n = chosen.size;
  return createPortal(
    <div
      className="scrim"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dlg fu-dlg" role="dialog" aria-modal="true" aria-labelledby="fu-t" tabIndex={-1} ref={box}>
        <h2 id="fu-t">Dar seguimiento</h2>
        <p className="help">Un toque marca o quita cada uno. Recordar deja un comentario a tu nombre que menciona a la persona.</p>
        <div className="fu-steps">
          {steps.map((step) => (
            <Step
              key={step.r.id}
              step={step}
              on={chosen.has(step.r.id)}
              error={errors[step.r.id]}
              busy={sending}
              now={now}
              onToggle={() => toggle(step.r.id)}
            />
          ))}
        </div>
        <div className="foot-d">
          <button className="btn-s primary" disabled={!n || sending} onClick={() => void send()}>
            {sending ? 'Enviando…' : n > 1 ? `Enviar ${n} acciones` : n ? 'Enviar 1 acción' : 'Enviar'}
          </button>
          <button className="btn-s" disabled={sending} onClick={close}>
            Cancelar
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
