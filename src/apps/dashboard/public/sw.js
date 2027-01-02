// The browser's notices (#1197), with the dashboard closed too. It only shows
// them and opens what they're about: it answers no request of the page, so
// nothing of the dashboard is kept here.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

// Safari takes the permission back from who gets one and doesn't show it.
const mustShow = /^((?!chrome|android).)*safari/i.test(self.navigator.userAgent);

// Looking at it already. A chat's isn't sent once it's read.
async function looking(path) {
  if (mustShow) return false;
  const to = new URL(path, self.location.origin);
  if (to.searchParams.has('chat')) return false;

  return (await windows()).some((page) => page.focused && new URL(page.url).pathname === to.pathname);
}

async function show({ title, body, path, tag }) {
  // The one of Probar is asked for from the page itself.
  if (tag !== 'test' && (await looking(path))) return;

  await self.registration.showNotification(title, { body, tag, renotify: true, icon: '/icons/app-192.png', badge: '/icons/badge-96.png', data: { path } });
}

self.addEventListener('push', (event) => {
  if (event.data) event.waitUntil(show(event.data.json()));
});

// In the page that's open, if it answers; if not, in a new one.
const ANSWER_MS = 800;
function ask(page, path) {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done(true);
    setTimeout(() => done(false), ANSWER_MS);
    page.postMessage({ type: 'open-notice', path }, [port2]);
  });
}

async function open(path) {
  const pages = await windows();
  const page = pages.find((one) => one.focused) ?? pages.find((one) => one.visibilityState === 'visible') ?? pages[0];
  if (page) {
    const shown = await page.focus().catch(() => null);
    if (shown && (await ask(shown, path))) return;
  }
  await self.clients.openWindow(path);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.path ?? '/'));
});
