import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

// The workspace's tools (#1670), and one of them asked now: whether it
// answers, and what there is for each repository to choose.

const keyOf = (slug: string) => ['settings', 'tools', slug];
const checkKey = (slug: string, id: string) => ['settings', 'tool-check', slug, id];

const load = (slug: string) => ok(client.api.settings.workspaces[':slug'].tools.$get({ param: { slug } }));

export type ToolsData = Awaited<ReturnType<typeof load>>;
export type Tool = ToolsData['tools'][number];

export const useTools = (slug: string) => useQuery({ queryKey: keyOf(slug), queryFn: () => load(slug) });

export const useCheck = (slug: string, tool: Tool) =>
  useQuery({
    queryKey: checkKey(slug, tool.id),
    queryFn: () => ok(client.api.settings.workspaces[':slug'].tools[':id'].check.$post({ param: { slug, id: tool.id } })),
    enabled: tool.state === 'ok' || tool.state === 'refused',
    staleTime: 60_000,
    retry: false,
  });

// After a change: what the page shows, read again; and with another
// credential, whether it answers.
export function useReload(slug: string) {
  const queryClient = useQueryClient();

  return async (id?: string) => {
    await queryClient.invalidateQueries({ queryKey: keyOf(slug) });
    if (id) await queryClient.invalidateQueries({ queryKey: checkKey(slug, id) });
  };
}

// The address of its page, or of the tab without one.
export const at = (slug: string, tool?: string) => `${slug}/herramientas${tool ? `/${tool}` : ''}`;
