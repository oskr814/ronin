// What a preview's worker still does once the preview is handed over, its
// lock is free and its command closed: nobody waits for it, and another
// worker may already be on the same preview (worker.ts).

const jobs: Array<() => Promise<void>> = [];

export function later(job: () => Promise<void>): void {
  jobs.push(job);
}

export async function runLater(): Promise<void> {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job();
}
