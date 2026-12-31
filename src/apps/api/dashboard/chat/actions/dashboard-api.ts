import { DASHBOARD_READS } from '@platform/actions/catalog/chat/dashboard-api.js';
import { writtenPath } from '@platform/actions/catalog/chat/dashboard-writes.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import type { DashboardBindings } from '@domains/access/types.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { getDb } from '@platform/db/db.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { workspaceIdOf, workspaceRepos } from '../workspace.js';
import type { Read } from './reads.js';

// `ronin-act ronin GET /api/…` (#1652), and the few writes that are only a call: the dashboard's API, asked by the
// chat's agent as the person who wrote. The same app that serves the page,
// with their session and what they see now, so each route's own checks are
// the ones that count. Only the paths of the catalog's list.

type Serve = (request: Request, env: Partial<DashboardBindings>) => Response | Promise<Response>;

let serve: Serve | null = null;

// The dashboard's app, given when the API starts: its routes import the chat's.
export function serveReads(app: { fetch: Serve }): void {
  serve = (request, env) => app.fetch(request, env);
}

const MAX_ANSWER = 1_000_000;

// tone: keep, answers to the agent.
const NOT_READ = 'esa ruta no se lee desde aquí: `ronin-act ronin --help` dice cuáles sí';
const TOO_BIG = 'la respuesta es demasiado grande: pide algo más acotado, como un solo ítem o un solo archivo';

// An item's id, as one segment: `northwind%2Fshoppingcart%2327`, `tienda%2FSAN-39`.
const ITEM = '[\\w-][\\w.-]*%2F[\\w.-]+(?:%23\\d+)?';

const PATTERNS = Object.keys(DASHBOARD_READS).map(
  (path) => new RegExp(`^${path.replace(':n', '\\d{1,15}').replace(':id', path.startsWith('/api/items') ? ITEM : '[\\w-][\\w.-]{0,119}')}$`),
);

const WRITTEN_ITEM = /^\/api\/items\/((?:[\w.-]+\/)?(?:[\w.-]*#\d+|[A-Za-z][A-Za-z0-9_]*-\d+))(\/.*)?$/;

// The path as the API takes it: an item is written as people do (`/api/items/northwind/shoppingcart#27/detail`),
// and `#27` is of the conversation's repository.
export function apiPath(given: string, row: Pick<ChatAction, 'repo' | 'item'>): { path: string; query: URLSearchParams } | null {
  const whole = given.trim().replace(/^(?!\/)/, '/');
  const cut = whole.indexOf('?');
  const written = (cut < 0 ? whole : whole.slice(0, cut)).replace(/\/$/, '');
  const query = new URLSearchParams(cut < 0 ? '' : whole.slice(cut + 1).replaceAll('#', '%23'));

  const [, item, rest = ''] = WRITTEN_ITEM.exec(written) ?? [];
  const path = item ? `/api/items/${encodeURIComponent(item.startsWith('#') ? `${row.repo}${item}` : item)}${rest}` : written;
  if (!PATTERNS.some((shape) => shape.test(path))) return null;

  const asked = query.get('item');
  if (asked?.startsWith('#')) query.set('item', `${row.repo}${asked}`);
  // Without one, the conversation's own.
  if (!asked && !isWorkspaceItem(row.item)) query.set('item', row.item);
  if (!query.get('repo')) query.set('repo', row.repo);

  return { path, query };
}

// What's masked in every text: a run's record may have printed a credential.
const masked = (value: unknown): unknown => {
  if (typeof value === 'string') return maskCredentials(value);
  if (Array.isArray(value)) return value.map(masked);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, masked(inner)]));

  return value;
};

const RECORDS = /^\/api\/(?:runs|read\/runs|items\/[^/]+$)/;

// Hoy's, of the workspace the conversation is of.
async function accessFor(person: Person, row: Pick<ChatAction, 'item'>, path: string) {
  if (path !== '/api/read/attention' || !isWorkspaceItem(row.item)) return person.access;
  const ours = new Set((await workspaceRepos(getDb(), workspaceIdOf(row.item), person.access)).map((r) => r.productRepo));

  return { ...person.access, repos: person.access.repos.filter((r) => ours.has(r.repo)) };
}

export async function readApi(person: Person, row: Pick<ChatAction, 'repo' | 'item' | 'input'>): Promise<Read> {
  const asked = apiPath(String(row.input.path), row);
  if (!asked) return { why: NOT_READ };
  if (!serve) throw new Error('chat: falta la API del tablero (serveReads)');

  const access = await accessFor(person, row, asked.path);
  const request = new Request(`http://localhost${asked.path}?${asked.query}`);
  const response = await serve(request, { session: person.session, access, reading: true });
  const text = await response.text();
  if (!(response.headers.get('content-type') ?? '').startsWith('application/json')) return { why: NOT_READ };
  if (!response.ok) return { why: String((JSON.parse(text) as { error?: unknown }).error ?? `la API respondió ${response.status}`) };
  if (text.length > MAX_ANSWER) return { why: TOO_BIG };

  return { result: { raw: JSON.stringify(RECORDS.test(asked.path) ? masked(JSON.parse(text)) : JSON.parse(text), null, 1) } };
}

// A write the catalog's table has (dashboard-writes.ts), as the page would
// send it: the route says whether this person may.
export async function writeApi(person: Person, row: Pick<ChatAction, 'repo' | 'input'>): Promise<Read> {
  if (!serve) throw new Error('chat: falta la API del tablero (serveReads)');

  const path = pathOf(String(row.input.path), row.repo);
  const body = ownItem(row.input.body, row.repo);
  const request = new Request(`http://localhost${path}`, {
    method: String(row.input.method),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await serve(request, { session: person.session, access: person.access });
  const answer = (await response.json().catch(() => ({}))) as { error?: unknown };

  return response.ok ? { result: {} } : { why: String(answer.error ?? `la API respondió ${response.status}`) };
}

// `#27` is of the conversation's repository, in the path and in what's sent.
const ownItem = (body: unknown, repo: string) => {
  const given = (body ?? {}) as Record<string, unknown>;

  return typeof given.item === 'string' && given.item.startsWith('#') ? { ...given, item: `${repo}${given.item}` } : given;
};

const ITEM_IN_PATH = /^\/api\/(items|follows)\/((?:[\w.-]+\/)?(?:[\w.-]*#\d+|[A-Za-z][A-Za-z0-9_]*-\d+))(\/.*)?$/;

function pathOf(given: string, repo: string): string {
  const path = writtenPath(given);
  const [, of, item, rest = ''] = ITEM_IN_PATH.exec(path) ?? [];

  return item ? `/api/${of}/${encodeURIComponent(item.startsWith('#') ? `${repo}${item}` : item)}${rest}` : path;
}
