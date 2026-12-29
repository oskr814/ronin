import { Glyph } from '@ui/components/Glyph.js';
import { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { lazyNamed } from './lazy.js';
import { LINK_ENTRY, S } from './state.js';
import { isGithubUrl } from '@apps/dashboard/src/lib/github-web.js';

// The dialogs nobody sees on opening the dashboard, each its own file (#504).
const NewIssue = lazyNamed(() => import('./NewIssue.js'), 'NewIssue');
const KeysHelp = lazyNamed(() => import('./KeysHelp.js'), 'KeysHelp');

// What opens on top of the page, on the body: a note, the keys' help, a new
// issue, and the notice to log in again in another tab.

// What went well comes with a check; what couldn't be done, without.
export const toastDone = (message: string) => !/^(No se pudo|Ningún|Sin cambios)/.test(message);

export function Toast() {
  const t = S.toast;
  if (!t) return null;
  const done = toastDone(t.message);
  return createPortal(
    <div key={t.id} className={`toast${t.leaving ? ' leaving' : ''}`} role={done ? 'status' : 'alert'}>
      {done && (
        <span className="tick" aria-hidden="true">
          <Glyph name="check" />
        </span>
      )}
      {t.message}
      {t.url && isGithubUrl(t.url) ? (
        <>
          {' '}
          <a href={t.url} target="_blank" rel="noopener">
            Ver <Glyph name="out" />
          </a>
        </>
      ) : null}
    </div>,
    document.body,
  );
}

export function Relogin() {
  if (!S.relogin) return null;
  if (S.entry === 'link')
    return createPortal(
      <div id="relogin" className="relogin" role="alert">
        <span>
          {S.relogin} Lo que escribiste sigue aquí: entra en otra pestaña y vuelve a enviarlo. {LINK_ENTRY}
        </span>
      </div>,
      document.body,
    );
  return createPortal(
    <div id="relogin" className="relogin" role="alert">
      <span>{S.relogin} Lo que escribiste sigue aquí: entra en otra pestaña y vuelve a enviarlo.</span>
      <a
        className="btn-s primary"
        href="/"
        target="_blank"
        rel="noopener"
        onClick={() => {
          S.reloginOpened = true;
        }}
      >
        Entrar
      </a>
    </div>,
    document.body,
  );
}

// A new issue (NewIssue.tsx), when someone asks for one.
export function NewIssueLayer() {
  if (!S.newIssue) return null;

  return (
    <Suspense fallback={null}>
      <NewIssue />
    </Suspense>
  );
}

// The keys' help (KeysHelp.tsx), when someone asks for it.
export function KeysHelpLayer() {
  if (!S.keysHelp) return null;

  return (
    <Suspense fallback={null}>
      <KeysHelp />
    </Suspense>
  );
}
