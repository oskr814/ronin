// The login of `codex login`, without a one-time code: for an organization
// that has the device code turned off. codex listens on 127.0.0.1:1455 of
// its own machine and prints a link; after signing in, OpenAI sends the
// browser there with the login's answer. When ronin runs in Docker or on
// another machine, the browser finds nobody at that address: the person
// pastes it in Ajustes, and ronin gives it to codex from here.
//
// What codex prints (codex-cli 0.180.0):
//
//   Starting local login server on http://localhost:1455.
//   If your browser did not open, navigate to this URL to authenticate:
//
//   https://auth.openai.com/oauth/authorize?…&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&…&state=…

const EXCHANGE_TIMEOUT_MS = 60_000;
const SUCCESS_TIMEOUT_MS = 10_000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
// What OpenAI adds to the address, and codex reads: nothing else goes through.
const ANSWER = ['code', 'state', 'scope', 'error', 'error_description'];

// What was pasted isn't this login's answer: it can be pasted again.
export class CodexCallbackError extends Error {}

const asUrl = (text: string): URL | null => (URL.canParse(text) ? new URL(text) : null);

// Where codex waits for the answer, as its link says.
function callbackOf(authUrl: string): { at: URL; state: string } | null {
  const link = asUrl(authUrl);
  const at = asUrl(link?.searchParams.get('redirect_uri') ?? '');
  const state = link?.searchParams.get('state');

  return at && state && at.protocol === 'http:' && LOOPBACK.has(at.hostname) ? { at, state } : null;
}

// The link, once codex printed it whole; null before.
export function parseBrowserAuth(text: string): string | null {
  const links = text.match(/https?:\/\/\S+(?=\s)/g) ?? [];

  return links.find((link) => callbackOf(link)) ?? null;
}

// The address to call codex at, from the one pasted: always where codex
// said it waits, with only the login's answer. Throws CodexCallbackError
// when it isn't the one of this login.
export function callbackUrl(authUrl: string, pasted: string): string {
  const expected = callbackOf(authUrl);
  if (!expected) throw new Error('codex no dijo a qué dirección vuelve el navegador');

  // Some browsers copy it without its http://.
  const text = pasted.trim();
  const answer = asUrl(/^https?:\/\//i.test(text) ? text : `http://${text}`)?.searchParams;
  if (!answer || !(answer.get('code') || answer.get('error')))
    throw new CodexCallbackError(`Esa no es la dirección a la que llegó el navegador: es la que empieza con ${expected.at.host}${expected.at.pathname}`);
  if (answer.get('state') !== expected.state)
    throw new CodexCallbackError('Esa dirección es de otro inicio de sesión: abre el enlace de esta página y pega la dirección a la que llega.');

  const url = new URL(expected.at);
  for (const key of ANSWER) {
    const value = answer.get(key);
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.href;
}

// The browser's part: codex changes the answer for the login, saves it, and
// sends the browser to its own /success, which is what makes it end.
export async function deliverCallback(url: string): Promise<void> {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS) });
  await res.body?.cancel();
  if (res.status >= 400) throw new Error(`codex no aceptó la dirección (${res.status})`);

  const next = asUrl(res.headers.get('location') ?? '');
  if (!next || !LOOPBACK.has(next.hostname)) return;

  const done = await fetch(new URL('/success', url), { redirect: 'manual', signal: AbortSignal.timeout(SUCCESS_TIMEOUT_MS) });
  await done.body?.cancel();
}
