import { toggleRail } from '../state/rail.js';

// Folds the sidebar to its rail of icons (#1077).
export function FoldButton() {
  return (
    <button
      type="button"
      className="side-fold"
      title="Plegar la barra lateral ([)"
      aria-label="Plegar la barra lateral"
      aria-keyshortcuts="["
      onClick={toggleRail}
    >
      «
    </button>
  );
}
