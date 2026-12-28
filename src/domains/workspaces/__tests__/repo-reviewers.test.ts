import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

const members = vi.hoisted(() => vi.fn());
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => ({ code: { teamMembers: members }, project: { repo } }) }));
vi.mock('../settings.js', () => ({ SettingsError: class SettingsError extends Error {} }));

const { applyReviewersChange, withTeamRead } = await import('../repo-reviewers.js');

const REPO = 'Northwind/shoppingcart';
const apply = (raw: Record<string, unknown>, body: Record<string, unknown>) => {
  const changes: Array<{ what: string; from: string; to: string }> = [];
  applyReviewersChange(raw, body, changes);
  return changes.map((c) => `${c.from} → ${c.to}`);
};

beforeEach(() => members.mockReset().mockResolvedValue([{ id: '1', login: 'ana' }]));

describe('who reviews in a repo', () => {
  it('keeps the team as its address has it, with what was not said', async () => {
    const body = await withTeamRead(REPO, { reviewers: { team: ' @northwind/Web ' } });

    expect(body.reviewers).toEqual({ team: 'web', max: 4, exclude: [] });
    expect(members).toHaveBeenCalledWith({ repo: REPO }, 'web');
  });

  it('refuses a team of another organization, one it cannot read and an empty one', async () => {
    const save = () => withTeamRead(REPO, { reviewers: { team: 'web' } });

    await expect(withTeamRead(REPO, { reviewers: { team: 'contoso/web' } })).rejects.toThrow('tiene que ser de Northwind');
    members.mockRejectedValueOnce(new IntegrationError('forbidden', 'x'));
    await expect(save()).rejects.toThrow('le falta el permiso');
    members.mockResolvedValueOnce([]);
    await expect(save()).rejects.toThrow('no tiene a nadie');
  });

  it('writes it, says what changed, and takes it off', () => {
    const raw: Record<string, unknown> = {};

    expect(apply(raw, { reviewers: { team: 'web', max: 3, exclude: ['luis'] } })).toEqual(['nadie → web, hasta 3, sin luis']);
    expect(apply(raw, { reviewers: null })).toEqual(['web, hasta 3, sin luis → nadie']);
    expect(raw).toEqual({});
    expect(() => apply(raw, { reviewers: { team: 'web', max: 0, exclude: [] } })).toThrow('de 1 a 20');
  });
});
