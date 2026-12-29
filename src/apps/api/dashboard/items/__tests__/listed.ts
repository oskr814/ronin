import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { listActions as listOf, runAction as runListed } from '../actions.js';
import type { Post, RunActionDeps } from '../actions/run.js';
import type { ItemDetail, ItemRef, RepoGithub, Wake } from '../types.js';

// An item's list and running one of its actions, from the same item, as
// actionsOf and the route do, for someone with the permission and no account
// connected. `paths`: each app's folder; without it, the apps have none.

// As a preview brings them up: pages, each saying it needs the last one, for the change to pick.
const upAppsOf = (apps: string[], paths: Record<string, string>) =>
  apps.map((name) => ({ name, path: paths[name] ?? '', needs: name === apps.at(-1) ? [] : [apps.at(-1)!], page: true, uses: [] }));
const appsOf = (apps: string[], paths: Record<string, string>) => Object.fromEntries(apps.map((a) => [a, paths[a] ?? '']));

export function listActions(
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  _login: string,
  apps: string[] = [],
  paths: Record<string, string> = {},
) {
  return listOf({ ref, gh, detail, apps: appsOf(apps, paths), upApps: upAppsOf(apps, paths), person: { can: true, identity: null, ronin: null } });
}

export function runAction(
  entry: RepoEntry,
  ref: ItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  session: Session,
  id: string,
  text?: unknown,
  post?: Post,
  apps: string[] = [],
  app?: unknown,
  close?: RunActionDeps['close'],
  wake?: Wake,
  rerun?: RunActionDeps['rerun'],
  base?: string,
  fresh?: boolean,
  names?: string[],
) {
  const actions = listActions(ref, gh, detail, session.login, apps);

  return runListed(
    entry,
    ref,
    actions,
    session,
    { id, text, app, ...(names ? { apps: names } : {}), ...(base !== undefined ? { base } : {}), ...(fresh ? { fresh } : {}) },
    { wake, post, close, rerun },
  );
}
