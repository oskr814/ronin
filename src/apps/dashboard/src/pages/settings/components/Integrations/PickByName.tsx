import { useEffect, useId, useState } from 'react';

// `code`: what also finds it whole, a project's key.
export interface NamedOption {
  id: string;
  label: string;
  code?: string;
}

interface Props {
  options: NamedOption[];
  value: string | null;
  label: string;
  placeholder: string;
  // The page's own mark for the field (data-…).
  mark: `data-${string}`;
  onChoose: (id: string) => void;
}

// One of the site's many (its JIRA projects, its teams): a text field with
// the browser's own list (a datalist), so one among hundreds is found by
// typing part of its name, not by scrolling a select.
export function PickByName({ options, value, label: fieldLabel, placeholder, mark, onChoose }: Props) {
  const list = useId();
  const label = options.find((o) => o.id === value)?.label ?? '';
  const [text, setText] = useState(label);

  useEffect(() => setText(label), [label]);

  // A whole option, as the list writes it, or its exact code.
  const match = (raw: string) => {
    const typed = raw.trim();
    if (!typed) return null;

    return options.find((o) => o.label === typed) ?? options.find((o) => o.code?.toLowerCase() === typed.toLowerCase()) ?? null;
  };
  const choose = (option: NamedOption) => {
    setText(option.label);
    if (option.id !== value) onChoose(option.id);
  };
  const settle = () => {
    const option = match(text);
    if (option) return choose(option);

    setText(label);
  };

  return (
    <>
      <input
        className="aj-in"
        type="text"
        list={list}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        aria-label={fieldLabel}
        {...{ [mark]: true }}
        value={text}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          setText(event.target.value);
          // Picked from the list: the whole option arrives at once.
          const picked = options.find((o) => o.label === event.target.value);
          if (picked) choose(picked);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') settle();
          if (event.key === 'Escape') setText(label);
        }}
        onBlur={settle}
      />
      <datalist id={list}>
        {options.map((o) => (
          <option key={o.id} value={o.label} />
        ))}
      </datalist>
    </>
  );
}
