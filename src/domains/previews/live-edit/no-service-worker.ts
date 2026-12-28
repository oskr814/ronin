import type { IncomingMessage, ServerResponse } from 'node:http';

// A preview installs no service worker (#1563). One that answers the
// navigations with its kept index.html, as vite-plugin-pwa's does, takes the
// page and the chat's iframe away from the proxy, and shows the app as it was
// before a change. And its origin comes back: a preview's port goes to
// another one later, with the worker still in the browser.
//
// Every script asked for as a worker is this one instead, for anyone, with
// the chat or without it. The browser asks again for the worker it has on
// each visit, so one installed before goes too. It answers no request, and
// removes itself.
//
// The pages are only loaded again when it takes the place of another worker,
// which served them: they register theirs again as they load, and with none
// before it that would never end.
const SCRIPT = `let replaced = false;
self.addEventListener('install', () => {
  replaced = Boolean(self.registration.active);
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const pages = replaced ? await self.clients.matchAll({ type: 'window' }) : [];
    await self.registration.unregister();
    for (const page of pages) if (page.frameType !== 'nested') page.navigate(page.url).catch(() => {});
  })());
});
`;

// The browser says so itself, on the worker's own script and nothing else.
export const asksForWorker = (req: IncomingMessage): boolean => req.headers['service-worker'] === 'script';

export function answerWorker(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': 'no-store',
    // Whatever scope the app registers it with, as its server might allow.
    'Service-Worker-Allowed': '/',
  });
  res.end(SCRIPT);
}
