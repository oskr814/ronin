// Makes the shared copy of an app's base data in its own process (#1586,
// base-data.ts): it brings a database up and fills it, which takes minutes.
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { makeBaseData, type BaseDataRequest } from './base-data.js';

const { repo, ...request } = workerRequest<BaseDataRequest>();

runWorker(`base-worker ${request.app}`, async () => {
  await withProductRepo(repo, () => makeBaseData(request));
});
