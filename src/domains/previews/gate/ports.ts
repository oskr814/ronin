import { getDb } from '@platform/db/db.js';
import type { PreviewState } from '../types.js';

// Which preview is behind each public port, of every repo: what the gate
// (gate.ts) asks on each request. Read from pr_previews at most once a
// second, and again at once for a port it doesn't know: a preview that has
// just come up writes its state before its ports are published.

export interface Behind {
  repo: string;
  pr: number;
  // Where to send it, in loopback: the app, or its chat's proxy for the first port.
  local: number;
}

const TTL_MS = 1_000;
// A port nobody has doesn't make the database read on every request.
const MISS_MS = 200;

export async function readPorts(): Promise<Map<number, Behind>> {
  const rows = await getDb().selectFrom('pr_previews').select(['repo', 'pr', 'state']).where('status', '=', 'up').execute();
  const ports = new Map<number, Behind>();
  for (const { repo, pr, state } of rows) {
    const { published, liveProxy } = state as unknown as PreviewState;
    (published ?? []).forEach((p, i) => ports.set(p.public, { repo, pr, local: i === 0 && liveProxy ? liveProxy : p.local }));
  }

  return ports;
}

export class PreviewPorts {
  private known = new Map<number, Behind>();
  private at = -Infinity;
  private reading: Promise<void> | null = null;

  constructor(
    private readonly read: () => Promise<Map<number, Behind>> = readPorts,
    private readonly now: () => number = Date.now,
  ) {}

  async behind(port: number): Promise<Behind | undefined> {
    const age = this.now() - this.at;
    if (age >= (this.known.has(port) ? TTL_MS : MISS_MS))
      await this.refresh().catch((error) => {
        // The database is away for a moment: what was there most likely still is.
        if (!this.known.has(port)) throw error;
      });

    return this.known.get(port);
  }

  // What answered there no longer does: it may have moved.
  forget(): void {
    this.at = -Infinity;
  }

  private refresh(): Promise<void> {
    this.reading ??= this.read()
      .then((ports) => {
        this.known = ports;
        this.at = this.now();
      })
      .finally(() => (this.reading = null));

    return this.reading;
  }
}
