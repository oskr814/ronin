// A person's brief, or what's urgent told to them (#961, apps/api/dashboard/brief/),
// as a job of its own: it ends when it's answered, and failed is asked for again.
import { getDb } from '@platform/db/db.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import type { BriefJob } from '@apps/api/dashboard/brief/queue.js';
import { runBrief } from '@apps/api/dashboard/brief/run.js';
import { runAsJob } from './child.js';

runWorker('brief', async () => {
  const job = workerRequest<BriefJob>();

  await runAsJob(() => runBrief(getDb(), job));
});
