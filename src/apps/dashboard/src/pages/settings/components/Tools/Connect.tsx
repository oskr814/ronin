import { useState, type FormEvent } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { KEPT, KNOWN, isKnown, type Kind } from './catalog.js';
import { at, useReload, type Tool } from './query.js';

// The form of a tool (#1670): to connect it, or to change what it has. It's
// asked before it's kept, so what's wrong shows here, next to what was typed.

type Auth = 'bearer' | 'basic' | 'header';
const AUTHS: Array<[Auth, string]> = [
  ['bearer', 'Token'],
  ['basic', 'Usuario y token'],
  ['header', 'Encabezado'],
];

export function Connect({ slug, kind, tool, onDone }: { slug: string; kind: Kind; tool?: Tool; onDone: () => void }) {
  const shell = useShell();
  const reload = useReload(slug);
  const text = isKnown(kind) ? KNOWN[kind] : null;
  const [name, setName] = useState(tool?.name ?? '');
  const [url, setUrl] = useState(tool?.url ?? text?.url.value ?? '');
  const [auth, setAuth] = useState<Auth>(tool?.auth.type ?? 'bearer');
  const [user, setUser] = useState(tool?.auth.type === 'basic' ? tool.auth.user : '');
  const [header, setHeader] = useState(tool?.auth.type === 'header' ? tool.auth.header : '');
  const [credential, setCredential] = useState('');
  const [paths, setPaths] = useState(tool?.paths.join('\n') ?? '');
  const [purpose, setPurpose] = useState(tool?.purpose ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const withUser = text ? Boolean(text.user) : auth === 'basic';
  const ready = Boolean(url.trim() && (tool || credential.trim()) && (!withUser || user.trim()) && (text || (name.trim() && paths.trim() && purpose.trim())));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    const json = {
      kind,
      url,
      ...(credential.trim() ? { credential } : {}),
      ...(withUser ? { user } : {}),
      ...(text ? {} : { name, purpose, auth, header, paths: paths.split('\n') }),
    };
    setBusy(true);
    setError(null);
    try {
      if (tool) {
        await ok(client.api.settings.workspaces[':slug'].tools[':id'].$post({ param: { slug, id: tool.id }, json }));
        await reload(tool.id);
        shell.toast('Guardado: responde.');
        onDone();
      } else {
        const made = await ok(client.api.settings.workspaces[':slug'].tools.$post({ param: { slug }, json }));
        await reload();
        shell.toast(`${text?.name ?? name.trim()} responde. Falta elegir qué repositorios la usan.`);
        shell.openSettings('workspaces', at(slug, made.slug));
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="aj-sec">
      <h2>{tool ? 'Cambiar la conexión' : 'Conexión'}</h2>
      <p className="aj-d">{KEPT}</p>
      <div className="aj-card">
        <form className="tool-form" onSubmit={(event) => void send(event)}>
          {text ? null : (
            <label>
              Nombre
              <input className="aj-in" value={name} placeholder="Pedidos internos" onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <label>
            URL
            <input
              className="aj-in mono"
              inputMode="url"
              value={url}
              placeholder={text?.url.placeholder ?? 'https://api.example.com'}
              onChange={(e) => setUrl(e.target.value)}
            />
            {text?.url.help ? <small>{text.url.help}</small> : null}
          </label>
          {text ? null : (
            <div className="f">
              Cómo se autentica
              <span className="aj-seg" role="group" aria-label="Cómo se autentica">
                {AUTHS.map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={auth === id} onClick={() => setAuth(id)}>
                    {label}
                  </button>
                ))}
              </span>
            </div>
          )}
          {withUser ? (
            <label>
              Usuario
              <input className="aj-in mono" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
              {text?.user ? <small>{text.user.help}</small> : null}
            </label>
          ) : null}
          {!text && auth === 'header' ? (
            <label>
              Encabezado
              <input className="aj-in mono" value={header} placeholder="X-Api-Key" onChange={(e) => setHeader(e.target.value)} />
            </label>
          ) : null}
          <label>
            {text?.credential.label ?? (auth === 'header' ? 'Valor' : 'Token')}
            <input
              className="aj-in mono"
              type="password"
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              spellCheck={false}
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
            />
            <small>{[tool ? 'Vacío, queda el que ya tiene.' : '', text?.credential.help ?? 'Conviene uno de solo lectura.'].filter(Boolean).join(' ')}</small>
          </label>
          {text ? null : (
            <>
              <label>
                Rutas que se pueden consultar
                <textarea className="mono" rows={3} value={paths} placeholder={'/v1/orders/*\n/v1/logs'} onChange={(e) => setPaths(e.target.value)} />
                <small>Una por línea, y solo para leer. «*» es una parte cualquiera y «**», todo lo que siga. Lo que no está aquí se rechaza.</small>
              </label>
              <label>
                Para qué sirve
                <textarea
                  rows={2}
                  value={purpose}
                  placeholder="Por ejemplo: el estado de un pedido por su número."
                  onChange={(e) => setPurpose(e.target.value)}
                />
                <small>El agente lo lee para saber cuándo usarla.</small>
              </label>
            </>
          )}
          {error ? (
            <p className="bad" role="alert">
              {error}
            </p>
          ) : null}
          <div className="acts">
            <button type="submit" className="btn-s primary" disabled={!ready || busy}>
              {busy ? <Dot cls="live" /> : null}
              {busy ? 'Probando la conexión…' : tool ? 'Guardar' : 'Conectar'}
            </button>
            <button type="button" className="btn-s" disabled={busy} onClick={onDone}>
              Cancelar
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
