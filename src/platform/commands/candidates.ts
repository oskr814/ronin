import type { Comment } from './comment.js';

// What the tablero asked for on an issue (#446), read from the commands'
// queue: develop starts spikes and prototypes, and spec answers a spec.

export interface SpikeCandidate {
  issueNumber: number;
  // None in a repo whose apps ronin doesn't know yet.
  appName?: string;
  instruction?: string;
  trigger: Comment[];
}

export interface SpecCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface PrototypeCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}
