import type { VarsDraft } from '@apps/dashboard/src/lib/preview-vars.js';
import { ValueField } from './ValueField.js';

// The variables a preview lacks, by name, with a field for each (#1162): on
// ronin's card in the chat, and under a preview that didn't come up. Also what
// a tool's card asks for (#1670), where `shown`, its user, isn't masked.

export type NamedValues = Record<string, string>;

// Only the ones with a value: the rest stay as they are.
export const draftOf = (names: string[], values: NamedValues): VarsDraft => ({
  rows: names.flatMap((name, key) => (values[name] ? [{ key, name, value: values[name] }] : [])),
  remove: [],
});

export function NamedVars({
  names,
  shown,
  values,
  onChange,
  disabled,
}: {
  names: string[];
  shown?: string;
  values: NamedValues;
  onChange: (values: NamedValues) => void;
  disabled: boolean;
}) {
  return (
    <ul className="vars">
      {names.map((name) => (
        <li key={name}>
          <span className="mono var-name">{name}</span>
          <ValueField
            label={`Valor de ${name}`}
            shown={name === shown}
            value={values[name] ?? ''}
            disabled={disabled}
            onChange={(value) => onChange({ ...values, [name]: value })}
          />
        </li>
      ))}
    </ul>
  );
}
