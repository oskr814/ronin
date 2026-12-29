// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { appPathOf, designGuide } from './design-guide.js';
export { askBaseData, baseDataView, wantBaseData, type BaseDataView } from './base-data.js';
export { runOnApp, runningApp } from './app-run.js';
export { takeAppTurn } from './budget.js';
export { parseTeamNotes } from './team-notes.js';
export {
  VAR_NAME,
  appComposeFile,
  appDown,
  appPause,
  appRerun,
  appReseed,
  appStateDir,
  appUp,
  dataName,
  checkoutAgent,
  crashLogs,
  crashedServices,
  filledByRonin,
  maskVars,
  pruneKeptImages,
  pruneSnapshots,
  removeAppCheckout,
  reservedVar,
  restartCode,
  serviceLogs,
  startService,
  stepLabel,
  stepTimingsOf,
  stepsToResume,
  type AppVars,
  type CrashedService,
} from './app.js';
export { checkInBrowser, type BrowserFindings } from './browser-check.js';
export { EVIDENCE_BRANCH, evidenceUrl, publishEvidence } from './evidence-store.js';
export { readEvidence } from './evidence.js';
export { confineSteps } from './confine.js';
export { RONIN_AUTHOR, adoptRepoManifest, revertTo, saveManifestVersion, withVersion } from './manifest-store.js';
export { composeFilesOf } from './compose-files.js';
export { composeNames, mainApp } from './box/definition.js';
export { hasBaseData } from './seed-steps.js';
export type { AppManifest } from './manifest.js';
export {
  APP_MANIFEST_FILE,
  appPathsIn,
  appsTouched,
  manifestAt,
  manifestIn,
  parseAppManifest,
  composeEnvTemplates,
  publicPortsIn,
  publicUrl,
  publicizeTemplate,
  repoAppPaths,
  repoApps,
  repoOwnManifest,
  stepsToRerun,
  storedManifest,
} from './manifest.js';
export {
  MAX_VARS,
  changePreviewVars,
  dropPreviewVars,
  listPreviewVars,
  previewVarsOf,
  readPreviewVars,
  sweepPreviewVars,
  type PreviewVar,
  type VarsChange,
} from './preview-vars.js';
export { PrototypeDeclined, distinctPairs, makePrototype } from './prototype.js';
export { appStack, runServices, stackQuery } from './services.js';
export { composeServices } from './compose-services.js';
export type {
  AppDefinition,
  AppRun,
  AppSession,
  AppStep,
  AppUser,
  PrototypeBrowser,
  PrototypeDraft,
  PrototypeTaskBase,
  StepTiming,
  TeamNotes,
  TemplateContext,
} from './types.js';
