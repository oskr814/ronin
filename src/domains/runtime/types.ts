import type { AgentUser } from '@platform/agents/agent-user.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface EvidenceFile {
  // The local file.
  src: string;
  // Where it goes inside the branch, e.g. "backoffice/2026-10-12-7/F-0003/antes-1.png".
  path: string;
}

// One step of bringing an app up (box/definition.ts makes them from the
// manifest):
// - compose: start the services, waiting for them to be ready.
// - run: a command that has to finish (install, seed, migrate).
// - start: a long-running process (a dev server), stopped by appDown.
// - wait: poll a URL until it answers.
//
// `rerunOn`: globs over the repo's paths. When a running preview moves to a
// new commit of its PR, only the steps whose globs match a changed file run
// again — the dev servers pick up the rest on their own (see
// stepsToRerun).
//
// `after`: the steps it waits for, by name (`compose` is the compose one's),
// instead of every one before it: see step-order.ts.
export type AppStep =
  | { compose: 'up'; rerunOn?: string[]; after?: string[] }
  | RunStep
  | { start: string; name: string; rerunOn?: string[]; after?: string[] }
  | { wait: string; name?: string; timeoutSeconds?: number; rerunOn?: string[]; after?: string[] };

export interface RunStep {
  run: string;
  name?: string;
  timeoutSeconds?: number;
  rerunOn?: string[];
  after?: string[];
  // It loads base data (#1586): a copy of it replaces it (app/base-copy.ts).
  data?: true;
}

export interface Viewport {
  width: number;
  height: number;
  isMobile?: boolean;
}

export interface AppDefinition {
  // The app's own directory in the repo.
  path: string;
  // `files`: with none, the one Docker finds by itself. `services`: the ones
  // it needs, with what they depend on; without it, all. `ready`: what says
  // each is, run in its container.
  compose?: { files: string[]; services?: string[]; ready: Record<string, string> };
  steps: AppStep[];
  baseUrl: string;
  viewports: { desktop: Viewport; mobile: Viewport };
  // It runs in a box with a network of its own (box/box.ts), where each app
  // of the file answers on its port of localhost.
  box: { ports: number[] };
}

// Where an app up answers. `port`: the one of this host for each of its
// ports. For whoever looks at it from elsewhere, `publicHost`: in a /preview,
// the runner's tailnet name over HTTPS (see preview.ts), and in personal
// mode (#596) http://localhost on a port of the preview range.
export interface TemplateContext {
  port: Record<string, number>;
  publicHost?: string;
  // With publicHost: https (the tailnet), unless it says http (personal
  // mode's localhost, #596).
  publicScheme?: 'http' | 'https';
  // The port each local one is published on, when that isn't the same
  // number: a preview publishes in its own range (preview.ts).
  publicPorts?: Record<string, number>;
}

export interface AppState {
  appName: string;
  project: string;
  // AppUpOptions.instance: a project of its own, whose images go with it.
  instance?: string;
  composeFile?: string;
  processes: Array<{ name: string; pid: number }>;
  // The container its processes run in (box/box.ts).
  box?: string;
  // The agent's user its code runs as (AppUpOptions.as).
  as?: AgentUser;
  // The names of the variables its compose file was written with (app/vars.ts): never a value.
  vars?: string[];
  // Set once the app is fully up — what attachApp needs to hand a running
  // app to another process.
  baseUrl?: string;
  ctx?: TemplateContext;
}

export interface AppSession {
  appName: string;
  app: AppDefinition;
  dir: string;
  baseUrl: string;
  ctx: TemplateContext;
  stateDir: string;
  // How long each step of the manifest took on this run (appUp, appRerun),
  // and the wait for baseUrl at the end. An app attached from another
  // process (attachApp) has none.
  steps?: StepTiming[];
  // Its data had no shared copy to start from (app/base-copy.ts).
  noBaseCopy?: boolean;
}

// One step of a run of the app: its label (stepLabel), how long it took,
// and whether it ran, failed, or wasn't run (not one of the steps to run
// again, or after one that failed).
export interface StepTiming {
  step: string;
  ms: number;
  outcome: 'ran' | 'failed' | 'skipped';
}

export interface AppUpOptions {
  // Suffix for the compose project, so this instance runs next to the app's
  // default one.
  instance?: string;
  // The host its public URLs have.
  publicHost?: string;
  // And its scheme, https unless said otherwise.
  publicScheme?: 'http' | 'https';
  // Gives the port a local one will be published on, when the caller
  // publishes in a range of its own; without it the public port is the
  // local one.
  publicPort?: (localPort: number) => Promise<number>;
  // The manifest's text, instead of the checkout's.
  manifest?: string;
  // The checkout is the agent's (#257): what runs the app's code — its
  // installs, builds and dev servers — runs as that user, with nothing of
  // ronin's environment, and the app's state stays out of the checkout.
  as?: AgentUser;
  // The commit the checkout is at. With it, its data start from the copy of
  // the main branch's (app/base-copy.ts): what a preview passes.
  snapshotCommit?: string;
  // The variables a person gave it (app/vars.ts): for its processes and
  // containers only. With any, it doesn't start from the shared copy: what
  // it seeds may have them.
  vars?: Record<string, string>;
  // The base data is in, and the rest of the app still comes up: what a
  // preview's own data waits for (#1586). Never said by an app without a
  // command for it: its database may not be ready until it's up.
  onData?: (home: Pick<AppSession, 'dir' | 'app' | 'appName'>) => void;
}

// A shot ready to deliver: always an image file (an HTML after is rendered),
// still inside the run's output dir.
export interface PrototypeShot {
  path: string;
  nota?: string;
  viewport: 'desktop' | 'mobile';
}

export interface PrototypeDraft {
  appName: string;
  resumen: string;
  // The same for the dev who decides, in parts (#406).
  team?: TeamNotes;
  // What the agent wrote for whoever asked, when the task asks for it (the
  // request portal).
  mensaje?: string;
  antes: PrototypeShot[];
  despues: PrototypeShot[];
  patch: string;
  // The script its captures came from (#411), when it wrote one.
  script?: string;
  // What it learned about the app, for its bitácora (#412), as the agent
  // wrote it: domains/knowledge's parseLearned reads it.
  learned?: unknown;
}

// What every task run on the app gets, from runOnApp.

export interface PrototypeTaskBase extends RunningApp {
  checkoutDir: string;
  // With a diff to start from: whether it applied (false: the base moved
  // and it no longer does, so the run starts from the base).
  startedFrom?: { applied: boolean };
  outputPath: string;
  mcpConfigPath: string;
  // The captures from a script (#411): the command that runs one, to which
  // the agent adds its script and the phase, and where it writes it.
  shots: { command: string; scriptPath: string };
}

// What a run on the app left, for whoever reads its result: while it lasts,
// its output dir and checkout still exist.
export interface AppRun {
  appName: string;
  dir: string;
  outDir: string;
  outputPath: string;
  // What the app's own startup changed, left out of the diff.
  generated: string[];
  // The draft the agent left in the checkout, as a diff (draftDiff).
  diff: () => Promise<string>;
  // A screenshot or an HTML file the agent named, as an image file.
  shot: (path: string, name: string) => Promise<{ path: string; viewport: 'desktop' | 'mobile' }>;
  // The script of captures the agent left (#411), if any.
  script: () => Promise<string | undefined>;
}

export interface PrototypeBrowser {
  // The MCP server's name, e.g. "admin-desktop".
  server: string;
  viewport: 'desktop' | 'mobile';
}

// The app a task runs on (app-run.ts's runOnApp).
export interface RunningApp {
  appName: string;
  appPath: string;
  outDir: string;
  baseUrl: string;
  browsers: PrototypeBrowser[];
}

export interface TeamNotes {
  changes: string[];
  tests: Array<{ ok: boolean; text: string }>;
  decide: string[];
  risks: string[];
}
