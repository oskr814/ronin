import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { chatKey } from '@apps/dashboard/src/lib/chat/api.js';
import { queryClient, S } from '@apps/dashboard/src/shell/state.js';
import { openChat, revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import type { BriefView } from '@apps/api/dashboard/brief/routes.js';
import type { FollowingView, SourceView } from '@apps/api/dashboard/brief/following.js';
import type { ProposedIssueView } from '@apps/api/dashboard/brief/propose.js';
import type { ChatView } from '@apps/api/dashboard/chat/types.js';

// The person's brief of the workspace (#961), as the dashboard reads and
// changes it. Only the files that load on their own use it.

export type { BriefView, FollowingView, ProposedIssueView, SourceView };

export const BRIEF_KEY = ['brief'];

export function useBrief() {
  return useQuery({ queryKey: BRIEF_KEY, queryFn: () => ok(client.api.brief.$get()) as Promise<BriefView>, refetchInterval: 60_000 });
}

export async function changeBrief(patch: { enabled?: boolean; dismissed?: boolean; at?: string; urgent?: boolean; mail?: boolean }): Promise<BriefView> {
  const now = (await ok(client.api.brief.$patch({ json: patch }))) as BriefView;
  queryClient.setQueryData(BRIEF_KEY, now);

  return now;
}

// Its conversation in the chat; `show`: in sight, also where it's hidden.
export function openBrief(conversation: string, show = true): void {
  if (S.chat.conversation !== conversation) {
    openChat(conversation);
    void queryClient.resetQueries({ queryKey: chatKey(null) });
  }
  if (show) revealChat();
}

// Creates some and discards the rest. What couldn't be done, in the API's words.
export async function decideIssues(create: string[], discard: string[]): Promise<string | null> {
  const done = (await ok(client.api.brief.proposals.$post({ json: { create, discard } }))) as { proposals: ProposedIssueView[]; error?: string };
  const now = new Map(done.proposals.map((p) => [p.id, p]));
  queryClient.setQueryData<ChatView>(chatKey(null), (c) =>
    c ? { ...c, actions: c.actions?.map((a) => (a.proposals ? { ...a, proposals: a.proposals.map((p) => now.get(p.id) ?? p) } : a)) } : c,
  );
  void queryClient.invalidateQueries({ queryKey: BRIEF_KEY });

  return done.error ?? null;
}

// What they asked of it and what it looks at (Seguimiento).
export const FOLLOWING_KEY = ['brief', 'following'];

export function useFollowing(on: boolean) {
  return useQuery({ queryKey: FOLLOWING_KEY, queryFn: () => ok(client.api.brief.following.$get()) as Promise<FollowingView>, enabled: on });
}

const keepFollowing = (now: FollowingView) => void queryClient.setQueryData(FOLLOWING_KEY, now);

export const dropRule = async (id: string) => keepFollowing((await ok(client.api.brief.rules[':id'].$delete({ param: { id } }))) as FollowingView);

export const switchSource = async (source: string, on: boolean) =>
  keepFollowing((await ok(client.api.brief.sources.$post({ json: { source, on } }))) as FollowingView);
