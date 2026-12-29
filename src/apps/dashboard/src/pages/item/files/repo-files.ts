import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

// The repository's files at a commit (#1146): all their paths, and one whole.
// A commit never changes, so what was read stays.

export type WholeText = { text: string } | { text: null; why: 'binary' | 'large' };

const param = (repo: string) => {
  const [owner, name] = repo.split('/');

  return { owner: owner!, name: name! };
};
const files = client.api.repos[':owner'][':name'].files;

export const useRepoPaths = (repo: string, sha: string) =>
  useQuery({
    queryKey: ['repo-paths', repo, sha],
    queryFn: async () => (await ok(files.$get({ param: param(repo), query: { sha } }))) as { paths: string[]; more: boolean },
    staleTime: Infinity,
    retry: false,
  });

export const useRepoFile = (repo: string, sha: string, path: string) =>
  useQuery({
    queryKey: ['repo-file', repo, sha, path],
    queryFn: async () => (await ok(files.content.$get({ param: param(repo), query: { sha, path } }))) as WholeText,
    staleTime: Infinity,
    retry: false,
  });
