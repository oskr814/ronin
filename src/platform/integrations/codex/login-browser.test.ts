import { describe, expect, it } from 'vitest';
import { CodexCallbackError, callbackUrl, parseBrowserAuth } from './login-browser.js';

// What codex-cli 0.180.0 prints (the state is invented).
const LINK =
  'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&code_challenge=abc&state=IaYq_gj-Sc&originator=codex_cli_rs';
const PRINTED = `Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n${LINK}\n`;

describe('parseBrowserAuth', () => {
  it("reads OpenAI's link, not the address where codex listens", () => {
    expect(parseBrowserAuth(PRINTED)).toBe(LINK);
  });

  it('waits while the link is not whole', () => {
    expect(parseBrowserAuth(PRINTED.slice(0, -20))).toBeNull();
    expect(parseBrowserAuth(PRINTED.trimEnd())).toBeNull();
  });
});

describe('callbackUrl', () => {
  it('takes the address as copied, also without its http://', () => {
    const pasted = '127.0.0.1:1455/auth/callback?code=ac_x.y&scope=openid+email&state=IaYq_gj-Sc';

    expect(callbackUrl(LINK, ` ${pasted}\n`)).toBe('http://127.0.0.1:1455/auth/callback?code=ac_x.y&state=IaYq_gj-Sc&scope=openid+email');
    expect(callbackUrl(LINK, `http://${pasted}`)).toBe(callbackUrl(LINK, pasted));
  });

  it('always calls where codex waits, whatever host and path were pasted', () => {
    const url = callbackUrl(LINK, 'http://10.0.0.5:9000/admin?code=x&state=IaYq_gj-Sc&otra=1');

    expect(url).toBe('http://127.0.0.1:1455/auth/callback?code=x&state=IaYq_gj-Sc');
  });

  it("refuses what isn't an answer, and the one of another login", () => {
    expect(() => callbackUrl(LINK, 'hola')).toThrow(CodexCallbackError);
    expect(() => callbackUrl(LINK, LINK)).toThrow(/Esa no es la dirección/);
    expect(() => callbackUrl(LINK, 'http://127.0.0.1:1455/auth/callback?code=x&state=otro')).toThrow(/otro inicio de sesión/);
  });
});
