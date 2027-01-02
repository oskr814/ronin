import type { Db } from '@platform/db/db.js';
import { toolsOf } from '@platform/tools/store.js';
import type { ToolKindId } from '@platform/tools/kind.js';
import { MAIN, rulesOf, sourcesOff, WORK, type BriefRule } from '@domains/chat/brief/following.js';
import { mailOf } from './mail.js';

// Seguimiento (#961): what the person asked of their brief, and what it looks
// at, which is the workspace's and an administrator switches.

export interface SourceView {
  // 'work', 'main', or a tool's id.
  id: string;
  kind: 'work' | 'main' | ToolKindId;
  name: string;
  // Of a tool: its page in Ajustes.
  slug?: string;
  on: boolean;
  paused?: true;
}

export interface FollowingView {
  rules: BriefRule[];
  sources: SourceView[];
  // Where it goes by email; null where there's no way to.
  mailTo: string | null;
  // Whether they switch the sources.
  admin: boolean;
}

export async function sourcesOf(db: Db, workspaceId: string, repos: string[]): Promise<SourceView[]> {
  const off = await sourcesOff(db, workspaceId);
  const tools = new Map((await toolsOf(repos, db)).map((tool) => [tool.id, tool]));

  return [
    { id: WORK, kind: 'work', name: 'Trabajo detenido', on: !off.has(WORK) },
    { id: MAIN, kind: 'main', name: 'Rama principal', on: !off.has(MAIN) },
    ...[...tools.values()].map(({ id, kind, name, slug, paused }): SourceView => ({ id, kind, name, slug, on: !off.has(id), ...(paused ? { paused } : {}) })),
  ];
}

export async function followingOf(db: Db, workspaceId: string, repos: string[], login: string, admin: boolean): Promise<FollowingView> {
  const [rules, sources, mailTo] = await Promise.all([rulesOf(db, workspaceId, login), sourcesOf(db, workspaceId, repos), mailOf(login)]);

  return { rules, sources, mailTo, admin };
}
