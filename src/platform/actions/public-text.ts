import { marked } from 'marked';
import { config } from '@platform/config/config.js';

// What an agent's text can't take outside when ronin publishes it: an image
// of another site, which whoever opens the page (or the tracker itself) asks
// that site for, with whatever its address carries; and a credential.
//
// Two ways to use it: an action is refused, saying why (catalog.ts), and
// what a run leaves in a file is cleaned when it's read (publicJson).

const GITHUB = 'https://github.com/';
// Where GitHub and Linear keep the images people and ronin upload.
const IMAGE_HOSTS = ['github.com', 'uploads.linear.app'];
const IMAGE_DOMAINS = ['.githubusercontent.com'];

// The attributes of HTML that make a page ask for something on its own.
const LOADS_RE = /[\s"'/](?:src|srcset|poster|background|data|xlink:href)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

// By their shape, the ones nobody writes by chance: a sample password in a
// description isn't one.
const CREDENTIALS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // GitHub's.
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  // Anthropic's, OpenAI's and a gateway's.
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  // A whole JWT, as Codex's login.
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // AWS's and Slack's.
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
];

interface FoundImage {
  url: string;
  // How it's written: what to replace.
  raw: string;
  html: boolean;
}

// The site an address goes to; null for one in the page's own, or in the text itself.
function siteOf(url: string): string | null {
  // Written with entities, it isn't read here as a browser would.
  if (/&(?!amp;)#?\w+;/i.test(url)) return url;
  try {
    const { protocol, host } = new URL(url, GITHUB);
    if (protocol === 'data:') return null;
    if (IMAGE_HOSTS.includes(host) || IMAGE_DOMAINS.some((domain) => host.endsWith(domain)) || host === new URL(config.githubWebUrl).host) return null;

    return host || url;
  } catch {
    return url;
  }
}

function externalImages(text: string): FoundImage[] {
  if (!text.includes('![') && !text.includes('<')) return [];

  const found: FoundImage[] = [];
  // Read as Markdown, not by its look: code isn't an image, and an image
  // among escaped backticks is.
  void marked.walkTokens(marked.lexer(text, { gfm: true }), (token) => {
    if (token.type === 'image') found.push({ url: token.href, raw: token.raw, html: false });
    if (token.type !== 'html') return;
    for (const [, quoted] of token.raw.matchAll(LOADS_RE)) {
      const value = quoted!.replace(/^["']|["']$/g, '');
      // A srcset is a list: each with its size.
      for (const url of value.split(/,\s+/)) found.push({ url: url.trim().split(/\s+/)[0]!, raw: token.raw, html: true });
    }
  });

  return found.filter(({ url }) => siteOf(url) !== null);
}

// Why a text can't have those images; null when it can. `current`: what it
// replaces, whose images may stay.
export function refusedImages(text: string, current = ''): string | null {
  const had = new Set(externalImages(current).map(({ url }) => url));
  const added = externalImages(text).filter(({ url }) => !had.has(url));
  if (!added.length) return null;

  const sites = [...new Set(added.map(({ url }) => siteOf(url)))];
  // tone: keep, an answer to the agent.
  return `no se puede publicar una imagen de otro sitio (${sites.join(', ')}): pon su enlace, sin el «!»`;
}

export function refusedCredentials(text: string): string | null {
  // tone: keep, an answer to the agent.
  return CREDENTIALS.some((shape) => text.search(shape) >= 0) ? 'el texto trae lo que parece una credencial: sácala y nómbrala sin su valor' : null;
}

// Every text of an action's input, whatever its shape.
export function textsOf(input: unknown): string[] {
  if (typeof input === 'string') return [input];

  return input && typeof input === 'object' ? Object.values(input).flatMap(textsOf) : [];
}

// The text with its external images as links and its credentials out.
export function publicText(text: string): string {
  let out = text;
  for (const { url, raw, html } of externalImages(text)) out = out.replaceAll(raw, () => (html ? raw.replace(/<[^>]*>/g, '') + url : raw.slice(1)));
  for (const shape of CREDENTIALS) out = out.replace(shape, '[credencial]');

  return out;
}

// What a run left in a file for ronin to publish.
export function publicJson(raw: string): unknown {
  return JSON.parse(raw, (_key, value: unknown) => (typeof value === 'string' ? publicText(value) : value));
}
