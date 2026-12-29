import { Suspense, type ComponentProps } from 'react';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import type { AppsPick as Pick } from './AppsPick.js';

const AppsPick = lazyNamed(() => import('./AppsPick.js'), 'AppsPick');

// The apps of a preview, read only when its dialog opens: the dashboard
// doesn't load them to start. Meanwhile, the field keeps its place.
export function AppsField(props: ComponentProps<typeof Pick>) {
  return (
    <Suspense
      fallback={
        <div className="field" aria-busy="true">
          <span>Aplicaciones</span>
          <div className="multi" />
        </div>
      }
    >
      <AppsPick {...props} />
    </Suspense>
  );
}
