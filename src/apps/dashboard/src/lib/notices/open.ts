import { queryClient, S } from '@apps/dashboard/src/shell/state.js';
import { openChat, revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import { followPath } from '@apps/dashboard/src/shell/state/routes.js';
import { enterWorkspace } from '@apps/dashboard/src/shell/workspace.js';
import { chatKey } from '@apps/dashboard/src/lib/chat/api.js';

// What a notice is about (#1197), opened in the page: an item, or a
// conversation of a workspace (`?w=`) or of an item (`?chat=`).

// What the address asks for of the chat, which then loses it: it's asked once.
export async function openChatOfPath(): Promise<void> {
  const url = new URL(location.href);
  const chat = url.searchParams.get('chat');
  const workspace = url.searchParams.get('w');
  if (!chat) return;

  url.searchParams.delete('chat');
  url.searchParams.delete('w');
  history.replaceState(null, '', `${url.pathname}${url.search}`);
  if (workspace) {
    if (workspace !== S.snap?.workspaces?.current) await enterWorkspace(workspace, { stay: true });
    openChat(chat);
    void queryClient.resetQueries({ queryKey: chatKey(null) });
  }
  revealChat();
}

export async function openNotice(path: string): Promise<void> {
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin) return;

  history.pushState(null, '', `${url.pathname}${url.search}`);
  followPath();
  await openChatOfPath();
}

// A notice clicked with the dashboard already open (public/sw.js).
export function listenNotices(): () => void {
  const worker = navigator.serviceWorker;
  if (!worker) return () => {};
  const heard = (event: MessageEvent<{ type?: string; path?: string }>) => {
    if (event.data?.type !== 'open-notice' || !event.data.path) return;

    event.ports[0]?.postMessage('ok');
    void openNotice(event.data.path);
  };
  worker.addEventListener('message', heard);
  worker.startMessages?.();

  return () => worker.removeEventListener('message', heard);
}
