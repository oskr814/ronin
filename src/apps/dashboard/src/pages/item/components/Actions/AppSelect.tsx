import type { Action } from '@apps/dashboard/src/pages/item/model.js';

// The app an action runs on, one of the repo's.
export function AppSelect({ action, value, onPick }: { action: Action; value: string; onPick: (app: string) => void }) {
  return (
    <label className="field">
      <span>App</span>
      <select id="dlg-app" value={value} onChange={(e) => onPick(e.target.value)}>
        {action.apps?.map((app) => (
          <option key={app} value={app}>
            {app}
          </option>
        ))}
      </select>
    </label>
  );
}
