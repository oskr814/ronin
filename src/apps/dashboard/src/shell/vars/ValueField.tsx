// A variable's value as it's written (#1162): masked, and nothing of the
// browser's to remember it.
export function ValueField({
  label,
  shown,
  value,
  onChange,
  disabled,
}: {
  label: string;
  shown?: boolean;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <input
      type={shown ? 'text' : 'password'}
      className="var-value"
      aria-label={label}
      placeholder="Valor"
      autoComplete="off"
      data-1p-ignore
      data-lpignore="true"
      spellCheck={false}
      maxLength={16_000}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
