import type { CodeCapabilities } from '@platform/integrations/contract/code.js';

// What GitHub does, unless a connection says otherwise.
export const DEFAULT_CAPS: CodeCapabilities = {
  nativeAutoMerge: true,
  requiredChecks: true,
  webhooks: true,
  pendingReview: true,
  viewedFiles: true,
  reactions: true,
  ciJobs: true,
  publishReleases: true,
};
