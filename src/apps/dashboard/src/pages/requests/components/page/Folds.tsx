import type { ReactNode } from 'react';

// What's under the card of a request's page, folded: each line says what's
// in it, and it's drawn only once it's open.
export interface FoldOf<T extends string> {
  id: T;
  title: string;
  sub?: ReactNode;
  body: () => ReactNode;
}

export const foldId = (id: string) => `pd-fold-${id}`;

export function Folds<T extends string>({ folds, open, toggle }: { folds: Array<FoldOf<T>>; open: T[]; toggle: (id: T) => void }) {
  return (
    <div className="pd-folds">
      {folds.map((f) => {
        const shown = open.includes(f.id);

        return (
          <section key={f.id} id={foldId(f.id)}>
            <h2>
              <button type="button" aria-expanded={shown} onClick={() => toggle(f.id)}>
                <b>{f.title}</b>
                {f.sub && <span>{f.sub}</span>}
              </button>
            </h2>
            {shown && <div className="in">{f.body()}</div>}
          </section>
        );
      })}
    </div>
  );
}
