import { describe, it, expect, vi } from 'vitest';

const expired: string[] = [];
// What was read again, and " (waits)" when the next request waits for it.
const waits = (opts?: { wait?: boolean }) => (opts?.wait ? ' (waits)' : '');
vi.mock('../github.js', () => ({
  expireGithub: (repo: string, opts?: { wait?: boolean }) => expired.push(`repo ${repo}${waits(opts)}`),
  mergedOnGithub: (repo: string, numbers: number[]) => expired.push(`merged ${repo}#${numbers.join(',')}`),
  forgetGithub: (repo: string) => expired.push(`forgot ${repo}`),
  distrustGithub: () => expired.push('every repo'),
}));
vi.mock('../github-moved.js', () => ({ rereadGithub: (repo: string, numbers: number[]) => expired.push(`repo ${repo}#${numbers.join(',')}`) }));
vi.mock('../service/snapshot.js', () => ({ forgetReadiness: () => expired.push('readiness') }));
vi.mock('../detail.js', () => ({
  expireDetails: (repo: string, n: number, opts?: { wait?: boolean }) => expired.push(`page ${repo}#${n}${waits(opts)}`),
  expireWorkDetails: (id: string) => expired.push(`page ${id}`),
  distrustDetails: () => expired.push('every page'),
}));
vi.mock('../tracker.js', () => ({ expireOpen: () => expired.push('queues'), forgetOpen: () => expired.push('queues (waits)') }));
vi.mock('../files.js', () => ({
  expireFiles: (repo: string, n: number, opts?: { wait?: boolean }) => expired.push(`files ${repo}#${n}${waits(opts)}`),
  expireReviewsOf: (repo: string, n: number) => expired.push(`mine ${repo}#${n}`),
}));

const { applyLiveEvent } = await import('../freshness.js');
const { notifyChange } = await import('@platform/events/changes.js');

// #641: what another process says changed, on the bus, read again before the page asks.
describe('what the event bus changes on the dashboard', () => {
  it('a command that ended: its item, which the next request waits for, and the repo', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'done' });

    expect(expired).toEqual(['repo acme/tienda#12', 'page acme/tienda#12 (waits)', 'files acme/tienda#12 (waits)']);
  });

  it("the companion's changes: the PR's files, read again and waited for, and its commits (#1028)", () => {
    expired.length = 0;

    applyLiveEvent({ type: 'pr-changes', repo: 'acme/tienda', number: 12 });

    expect(expired).toEqual(['files acme/tienda#12 (waits)']);
  });

  it('a command that failed, too: it may have left something', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'failed' });

    expect(expired).toContain('page acme/tienda#12 (waits)');
  });

  it('nothing for a command still queued or running', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'queued' });
    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'running' });

    expect(expired).toEqual([]);
  });

  it("what the probe saw change: the repo, each number it could tell and everyone's reviews on it", () => {
    expired.length = 0;

    applyLiveEvent({ type: 'github', repo: 'acme/tienda', numbers: [7, 12] });

    expect(expired).toEqual([
      'repo acme/tienda#7,12',
      'page acme/tienda#7 (waits)',
      'files acme/tienda#7 (waits)',
      'page acme/tienda#12 (waits)',
      'files acme/tienda#12 (waits)',
      'mine acme/tienda#7',
      'mine acme/tienda#12',
    ]);
  });

  it('nothing for another event, or one without a repo', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'spec', repo: 'acme/tienda', number: 12 });
    applyLiveEvent({ type: 'chat' });

    expect(expired).toEqual([]);
  });
});

// #832: another domain says what it changed, and the tablero clears its own cache.
describe('what another domain changes on the dashboard', () => {
  it('the workspaces: what the installation is ready for, and the issues nobody delegated', () => {
    expired.length = 0;

    notifyChange({ type: 'workspaces' });

    expect(expired).toEqual(['readiness', 'queues (waits)']);
  });

  it('a repo: its sidebar, read again or from scratch', () => {
    expired.length = 0;

    notifyChange({ type: 'github', repo: 'acme/tienda' });
    notifyChange({ type: 'github', repo: 'acme/tienda', wait: true });
    notifyChange({ type: 'github', repo: 'acme/tienda', forget: true });

    expect(expired).toEqual(['repo acme/tienda', 'repo acme/tienda (waits)', 'forgot acme/tienda']);
  });
});

// #1293: what the periodic queries saw, and what nobody could say.
describe('what the trackers and a cut change on the dashboard', () => {
  it("another tracker's issues: their pages, and the ones nobody delegated", () => {
    expired.length = 0;

    applyLiveEvent({ type: 'tracker', repo: 'acme/tienda', items: ['tienda/ENG-12'] });

    expect(expired).toEqual(['page tienda/ENG-12', 'queues']);
  });

  it('everything, once the events are back after a cut', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'reconnected' });

    expect(expired).toEqual(['every repo', 'every page']);
  });
});
