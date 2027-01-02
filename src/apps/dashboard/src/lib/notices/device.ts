import { client, ok } from '@apps/dashboard/src/api.js';
import type { NoticesView } from '@apps/api/dashboard/notices/routes.js';

// This browser and the notices (#1197): whether it can have them, turning
// them on and off. Only what loads on its own uses it.

export type Support = 'on' | 'ask' | 'blocked' | 'iphone' | 'insecure' | 'unsupported';

const KEPT = 'ronin-notices';

// Whose they are in this browser, and the device's id.
interface Kept {
  login: string;
  id: string;
  endpoint: string;
}

export function keptHere(): Kept | null {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Kept | null;
  } catch {
    return null;
  }
}

function keepHere(kept: Kept | null): void {
  try {
    if (kept) localStorage.setItem(KEPT, JSON.stringify(kept));
    else localStorage.removeItem(KEPT);
  } catch {
    /* sin storage */
  }
}

// An iPad says it's a Mac, but for its screen that's touched.
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function supportHere(login: string): Support {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIos() ? 'iphone' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';

  return Notification.permission === 'granted' && keptHere()?.login === login ? 'on' : 'ask';
}

const BROWSERS: Array<[RegExp, string]> = [
  [/Edg\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

export function deviceName(agent = navigator.userAgent): string {
  const of = (list: Array<[RegExp, string]>) => list.find(([is]) => is.test(agent))?.[1];
  const browser = of(BROWSERS) ?? 'Navegador';
  const system = of(SYSTEMS);

  return system ? `${browser} en ${system}` : browser;
}

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const same = (a: ArrayBuffer | null, b: Uint8Array) => a !== null && a.byteLength === b.length && new Uint8Array(a).every((byte, i) => byte === b[i]);

async function subscribe(key: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const applicationServerKey = bytes(key);
  const now = await pushManager.getSubscription();
  // Turned on with a key the installation no longer has.
  if (now && !same(now.options.applicationServerKey, applicationServerKey)) await now.unsubscribe();
  else if (now) return now;

  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}

async function register(login: string, key: string): Promise<NoticesView> {
  const subscription = await subscribe(key);
  const { endpoint, keys } = subscription.toJSON();
  const json = { endpoint: endpoint!, keys: { p256dh: keys!.p256dh!, auth: keys!.auth! }, name: deviceName() };
  const { id, notices } = (await ok(client.api.notices.devices.$post({ json }))) as { id: string; notices: NoticesView };
  keepHere({ login, id, endpoint: endpoint! });

  return notices;
}

// From a click: browsers only ask then. Null when the person said no.
export async function turnOn(login: string, key: string): Promise<NoticesView | null> {
  if ((await Notification.requestPermission()) !== 'granted') return null;

  return register(login, key);
}

const subscriptionHere = async () => (await navigator.serviceWorker?.getRegistration('/'))?.pushManager?.getSubscription() ?? null;

// Here no more: also when signing out, or whoever comes next would get them.
export async function turnOff(): Promise<NoticesView | null> {
  const kept = keptHere();
  if (!kept) return null;
  keepHere(null);
  await subscriptionHere()
    .then((subscription) => subscription?.unsubscribe())
    .catch(() => {});

  return (await ok(client.api.notices.devices[':id'].$delete({ param: { id: kept.id } }))) as NoticesView;
}

// Each time the dashboard opens: the browser may have changed its address, or be someone else's now.
export async function checkHere(login: string): Promise<void> {
  const kept = keptHere();
  if (!kept) return;
  if (kept.login !== login) {
    keepHere(null);
    await (await subscriptionHere())?.unsubscribe();

    return;
  }
  if (supportHere(login) !== 'on') return;
  if ((await subscriptionHere())?.endpoint === kept.endpoint) return;

  const { key } = (await ok(client.api.notices.$get())) as NoticesView;
  if (key) await register(login, key);
}
