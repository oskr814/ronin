// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { previewChip } from './PreviewChip.js';

const failed = { kind: 'preview', status: 'failed' } as unknown as ItemCommand;

describe("the preview's chip", () => {
  it('says it failed while its item goes on, and only that it is down once it ended', () => {
    const labels = ['open', 'draft', 'merged', 'completed', 'not_planned'].map((github) => previewChip(undefined, failed, github).label);

    expect(labels).toEqual(['la preview no levantó', 'la preview no levantó', 'preview abajo', 'preview abajo', 'preview abajo']);
  });
});
