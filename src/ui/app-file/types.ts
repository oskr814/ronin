// The app file (#1586, part 5): how a repo's apps come up, short enough for
// a person to write. Docker's services, what to install, what to run once,
// and the apps. Everything runs from the root of the repo.
//
// Pure, with the rest of this folder: the dashboard's form checks what it
// edits with the same code as the API.

export interface Command {
  run: string;
  // The ones next to each other with the same group run at the same time.
  group?: string;
  // Only in `commands`: it loads the base data, so a copy of it replaces the
  // command, and reloading the data runs it again.
  data?: boolean;
}

export interface ComposeService {
  name: string;
  // Run inside the service's container: it's ready once it ends well.
  // Without it, the compose's healthcheck, or the one of a known database.
  ready?: string;
}

export interface AppEntry {
  run: string;
  // Where it answers, on localhost: without a port, 80.
  url: string;
  alias?: string;
  // The folder with its files, to tell which pull requests change it; it runs
  // from the root all the same. Without it, the whole repo.
  path?: string;
  // The apps it doesn't work without, by name: they come up with it.
  needs?: string[];
}

export interface AppFile {
  // Without it, the apps need no services.
  compose?: { file?: string; services?: ComposeService[] };
  install?: Command[];
  commands?: Command[];
  apps: AppEntry[];
  // How to prepare the repo for the agents (#1044), which isn't about the
  // apps: platform/agents/agent-setup reads it, and it stays as it's written.
  agent?: unknown;
}

// A service as the repo's compose file has it.
export interface FoundService {
  name: string;
  image: string;
  // How it's known to be ready when nobody says: its compose's healthcheck,
  // the check of a known database (its command), or none.
  check: string | null;
  dependsOn?: string[];
  // Docker leaves it out unless it's named.
  profiles?: string[];
}

export const HEALTHCHECK = 'healthcheck';

// The compose files of a repo, each with its services.
export type ComposeFiles = Record<string, FoundService[]>;
