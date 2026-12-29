import type { ReactNode } from 'react';
import type { AppFile, ComposeFiles } from '@ui/app-file/types.js';
import { Glyph } from '@ui/components/Glyph.js';

// What each card of the manifest's form gets, and the pieces they share.
export interface FormProps {
  file: AppFile;
  found: ComposeFiles;
  // What's wrong, by field: `apps.0.url`.
  bad: Record<string, string>;
  // The repo's own file: shown, never edited here.
  readOnly: boolean;
  set: (file: AppFile) => void;
}

export function Field({
  label,
  hideLabel,
  value,
  placeholder,
  bad,
  onChange,
}: {
  label: string;
  hideLabel?: boolean;
  value: string;
  placeholder: string;
  bad?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="mf-f">
      {hideLabel ? null : <span>{label}</span>}
      <input
        className="aj-in mono"
        aria-label={label}
        aria-invalid={Boolean(bad)}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {bad ? <small className="bad">{bad}</small> : null}
    </label>
  );
}

export const Tool = ({ name, label, disabled, onClick }: { name: 'up' | 'down' | 'close'; label: string; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="icon-b" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <Glyph name={name} />
  </button>
);

export function FormCard({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="aj-card mf-card">
      <div className="mf-h">
        <b>{title}</b>
        <small>{lead}</small>
      </div>
      {children}
    </div>
  );
}
