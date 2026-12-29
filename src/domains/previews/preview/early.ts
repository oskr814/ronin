import { withRunGroup } from '@platform/agents/run-group.js';
import type { AppSession } from '@domains/runtime/types.js';
import type { DataTimings, PreviewData } from '../types.js';
import type { PreviewChange } from './change.js';
import { prepareData, type DataHome } from './data.js';
import { DataLoad } from './load.js';

// The data of a preview that comes up, begun as soon as its base data is in
// (#1586): while the rest of the app starts, the agent already writes it. It
// belongs to that try: one that doesn't come up takes it along.

export interface GoingData {
  load: DataLoad;
  timings: DataTimings;
  data: Promise<PreviewData>;
}

type Going = GoingData & { ready(session: AppSession): void; lost(): void };

export class EarlyData {
  private going: Going | null = null;

  constructor(private init: { prNumber: number; pr: PreviewChange; group: string }) {}

  begin(home: DataHome, instruction?: string): void {
    if (this.going) return;

    const { prNumber, pr, group } = this.init;
    const load = new DataLoad();
    const timings: DataTimings = {};
    let ready: Going['ready'] = () => {};
    let lost: Going['lost'] = () => {};
    const up = new Promise<AppSession>((resolve, reject) => {
      ready = resolve;
      lost = () => reject(new Error('la aplicación no levantó'));
    });
    // Nobody may be waiting for it.
    up.catch(() => {});
    const data = withRunGroup(group, () => prepareData({ prNumber, pr, session: home, up, load, timings, ...(instruction ? { instruction } : {}) }));
    this.going = { load, timings, data, ready, lost };
  }

  // The try it was for is over.
  async drop(): Promise<void> {
    const { going } = this;
    this.going = null;
    if (!going) return;

    going.load.stop('drop');
    going.lost();
    await going.data;
  }

  // The app is up: the data under way, or from now on.
  take(session: AppSession, instruction?: string): GoingData {
    this.begin(session, instruction);
    const going = this.going!;
    going.ready(session);

    return going;
  }
}
