import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import type { NoticesView } from '@apps/api/dashboard/notices/routes.js';

// What the person chose of the notices (#1197).

export type { NoticesView };

const KEY = ['notices'];

export const useNotices = () => useQuery({ queryKey: KEY, queryFn: () => ok(client.api.notices.$get()) as Promise<NoticesView> });

export const setNotices = (view: NoticesView) => void queryClient.setQueryData(KEY, view);

export async function changeNotices(json: { kind: keyof NoticesView['kinds']; on: boolean } | { detail: boolean }): Promise<void> {
  setNotices((await ok(client.api.notices.$patch({ json }))) as NoticesView);
}

export async function removeNoticesIn(id: string): Promise<void> {
  setNotices((await ok(client.api.notices.devices[':id'].$delete({ param: { id } }))) as NoticesView);
}

export async function testNotices(id: string): Promise<void> {
  try {
    await ok(client.api.notices.devices[':id'].test.$post({ param: { id } }, { headers: { 'Content-Type': 'application/json' } }));
  } finally {
    // One the browser took off is no longer in the list.
    void queryClient.invalidateQueries({ queryKey: KEY });
  }
}
