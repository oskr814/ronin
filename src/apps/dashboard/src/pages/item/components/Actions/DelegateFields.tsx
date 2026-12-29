import { Suspense, type ComponentProps } from 'react';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import type { DelegatePick as Pick } from './DelegatePick.js';

const DelegatePick = lazyNamed(() => import('./DelegatePick.js'), 'DelegatePick');

// Where and with what a work is delegated, read only when its dialog opens,
// like the apps of a preview (AppsField).
export const DelegateFields = (props: ComponentProps<typeof Pick>) => (
  <Suspense fallback={null}>
    <DelegatePick {...props} />
  </Suspense>
);
