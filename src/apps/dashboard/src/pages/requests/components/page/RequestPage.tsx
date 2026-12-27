import { useState, type ReactNode, type Ref } from 'react';
import { Steps, type StepsAt } from '../Steps.js';

// A request's page (#1467), the same for the team and for who asked: its
// title and its phase, what was asked, its prototype, what comes next, and
// the rest folded. Each side gives what its API has.
export function RequestPage({
  number,
  title,
  crumb,
  actions,
  state,
  steps,
  asked,
  prototype,
  body,
  children,
}: {
  number: number;
  title: string;
  crumb: ReactNode;
  actions?: ReactNode;
  state: ReactNode;
  steps: StepsAt;
  asked: string;
  prototype?: ReactNode;
  body?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <>
      <div className="head pd-head">
        <div className="crumb">{crumb}</div>
        <div className="row">
          <h1>
            {title} <span className="n">P-{number}</span>
          </h1>
          {actions}
        </div>
        <div className="state">{state}</div>
        <Steps {...steps} />
      </div>
      <div className="pd-body" ref={body}>
        <div className="pd-one">
          <Asked key={number} text={asked} />
          {prototype}
          {children}
        </div>
      </div>
    </>
  );
}

const ASKED_MAX = 280;

// What was asked, in the words of who did; a long one, its beginning.
function Asked({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  if (!text.trim()) return null;

  const long = text.length > ASKED_MAX;

  return (
    <p className="pd-asks">
      {long && !whole ? `${text.slice(0, ASKED_MAX).trimEnd()}…` : text}
      {long && (
        <>
          {' '}
          <button type="button" className="link" aria-expanded={whole} onClick={() => setWhole(!whole)}>
            {whole ? 'Ver menos' : 'Ver completo'}
          </button>
        </>
      )}
    </p>
  );
}

// Its prototype is a page: it opens in a tab.
export function PrototypeRow({ version, sub, href }: { version: number; sub?: string | null; href: string }) {
  return (
    <div className="pd-proto">
      <span>
        <b>Prototipo</b> <small>{[`v${version}`, sub].filter(Boolean).join(' · ')}</small>
      </span>
      <a className="link" href={href} target="_blank" rel="noreferrer">
        Ver el prototipo
      </a>
    </div>
  );
}
