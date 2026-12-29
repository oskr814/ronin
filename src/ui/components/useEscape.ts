import { useEffect } from 'react';

// A list open inside a dialog: Escape closes it alone. On the window, to come
// before the page's own Escape, which closes the dialog.
export function useEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);

    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, close]);
}
