import type { PreviewData, PreviewTimings, PreviewCheck, PreviewCrash, PreviewPage } from '@domains/previews/types.js';

export interface PreviewDetail {
  prNumber: number;
  // Its app stopped, with its data kept; without it, it's up.
  paused?: boolean;
  data?: PreviewData;
  // What followed /preview: what was asked to be prepared.
  args?: string;
  // How long its last bring-up, resume or update took, phase by phase.
  timings?: PreviewTimings;
  // What didn't work when it came up, and the services that went down since.
  check?: PreviewCheck;
  crashed?: PreviewCrash[];
}

export interface PreviewView {
  prNumber: number;
  appName: string;
  url: string;
  startedAt?: string;
  expiresAt?: string;
  // Its pages, each with its URL, when there's more than one (#1586).
  pages?: PreviewPage[];
  // The apps it was brought up for; without it, all.
  chosen?: string[];
  // Still making the PR's test data (preview.ts).
  preparing?: boolean;
  // The commit it's on, and a newer one of the PR it couldn't follow in
  // place, with why (#919): it's never brought up from scratch on its own.
  sha: string;
  held?: { sha: string; reason: string };
  // Paused (#898, part 4): its app stopped with its data kept, since `at`,
  // for its time (`ttl`), to make room for another (`limit`) or because
  // ronin restarted. /preview brings it back at the PR's head.
  paused?: { at: string; by: 'ttl' | 'limit' | 'restart' | 'off' };
  // A live edit session on it (#752): its time doesn't run while it's open.
  live?: { id: string; owner: string; status: 'starting' | 'open' | 'finishing'; files: number };
  // What the last session that closed without finishing kept on a branch
  // apart, until its owner decides: why it closed, and when.
  kept?: { id: string; owner: string; branch: string; files: number; endedAt: string | null; reason: 'idle' | 'closed' | 'lost' | null; by: string | null };
}
