import { afterEach, describe, expect, it, vi } from 'vitest';
import { listActions } from '../actions.js';
import { hasAutoMerge } from '@domains/develop/sweep-merges.js';

// Auto-merge in the item's list, by the account ronin works with in the
// repo's workspace (#1393).
const mode = vi.hoisted(() => ({ githubLogin: 'ana', mode: 'personal' as string | undefined, previewsEnabled: true, personalAutoMerge: true }));
vi.mock('@platform/config/config.js', () => ({ config: mode }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const REPO = 'contoso/contoso';
const pr = {
  number: 849,
  title: '',
  url: '',
  author: 'ronin-de-ana',
  isDraft: false,
  headRefName: 'ronin/844/slice-1',
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
};
const gh = { repo: REPO, fetchedAt: '', blocks: {}, previews: [], openIssues: [], prIssue: {}, issues: [], prs: [pr] };

const listed = (distinctActor: boolean, { headRefName = pr.headRefName, nativeAutoMerge = false } = {}) =>
  listActions({
    ref: { kind: 'pr', number: 849 },
    gh: { ...gh, prs: [{ ...pr, headRefName }] },
    person: { can: true, identity: null, ronin: null, autoMerge: hasAutoMerge({ distinctActor }), nativeAutoMerge },
  }).find((a) => a.id === 'auto-merge-on');

const offersIt = (distinctActor: boolean) => listed(distinctActor) !== undefined;

afterEach(() => {
  Object.assign(mode, { mode: 'personal', personalAutoMerge: true });
});

describe('auto-merge in the list', () => {
  it("is offered in personal mode with an App or an account of ronin's, not with the person's own", () => {
    expect([offersIt(true), offersIt(false)]).toEqual([true, false]);
  });

  it('is not offered in personal mode until it is turned on', () => {
    mode.personalAutoMerge = false;

    expect([offersIt(true), offersIt(false)]).toEqual([false, false]);
  });

  it("is the host's own where it has one, but on a slice of ronin's (#1667)", () => {
    const own = listed(true, { headRefName: 'feat/envio', nativeAutoMerge: true });
    const slice = listed(true, { nativeAutoMerge: true });
    const without = listed(true, { headRefName: 'feat/envio' });

    expect(own).toMatchObject({ native: true, help: expect.stringContaining('Es el de GitHub') });
    expect(slice).toBeDefined();
    expect(slice).not.toHaveProperty('native');
    expect(without).not.toHaveProperty('native');
  });

  it("offers the host's own also where there is none of ronin's", () => {
    mode.personalAutoMerge = false;

    expect(listed(false, { headRefName: 'feat/envio', nativeAutoMerge: true })).toMatchObject({ native: true });
    expect(listed(false, { nativeAutoMerge: true })).toBeUndefined();
  });

  it('is always offered with a team', () => {
    Object.assign(mode, { mode: undefined, personalAutoMerge: false });

    expect([offersIt(true), offersIt(false)]).toEqual([true, true]);
  });
});
