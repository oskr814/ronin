// The tracker didn't say who its people are: why, and asking it again.
export function PeopleError({ error, busy, onRetry }: { error: Error; busy: boolean; onRetry: () => void }) {
  return (
    <span className="aj-ctl-row" role="alert">
      <span className="bad">No se pudieron leer las personas. {error.message}</span>
      <button type="button" className="btn-s" disabled={busy} onClick={onRetry}>
        Volver a intentar
      </button>
    </span>
  );
}
