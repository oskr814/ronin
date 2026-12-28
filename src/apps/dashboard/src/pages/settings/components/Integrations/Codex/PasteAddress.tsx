import { useState, type ReactNode } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { CodexLogin } from '@apps/dashboard/src/pages/settings/model.js';
import { useCodexCall } from './Login.js';

// A login without a code: after signing in, OpenAI sends the browser to an
// address of the machine codex runs on, which is ronin's. From another one
// that page doesn't load, and its address is what codex is missing.

export function PasteAddress({ login, waiting, onAnswer }: { login: CodexLogin; waiting: ReactNode; onAnswer: (next: CodexLogin) => void }) {
  const call = useCodexCall();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    const next = await call(
      () => ok(client.api.settings.codex[':account'].login.callback.$post({ param: { account: login.account }, json: { url: url.trim() } })),
      'No se pudo iniciar sesión en Codex.',
    );
    setBusy(false);
    if (next) onAnswer(next as CodexLogin);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div>
        Abre{' '}
        <a href={login.url} target="_blank" rel="noreferrer" data-intcodexlink>
          el inicio de sesión de OpenAI
        </a>{' '}
        y entra con la cuenta de ChatGPT. Al terminar, el navegador va a una dirección que empieza con <code>127.0.0.1</code>. Es normal que esa página no
        cargue: copia su dirección completa y pégala aquí.
      </div>
      <div className="cx-code">
        <input
          className="aj-in mono cx-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="http://127.0.0.1:1455/auth/callback?code=…"
          autoComplete="off"
          spellCheck={false}
          aria-label="Dirección a la que llegó el navegador"
          data-intcodexurl
        />
        <button type="submit" className="btn-s primary" data-intcodexsend disabled={busy || !url.trim()}>
          {busy ? 'Conectando…' : 'Conectar'}
        </button>
        {waiting}
      </div>
    </form>
  );
}
