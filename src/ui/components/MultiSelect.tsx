import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Chevron } from './Chevron.js';
import { Glyph } from './Glyph.js';
import { useEscape } from './useEscape.js';

// Several of a short list (#1586): a field with a chip for each one chosen,
// which its × takes out, and the list of Combobox, which stays open while
// they're marked. ↑ ↓ move,
// Space or Enter marks, Escape closes it (a second one, the dialog).

export interface MultiOption {
  value: string;
  // Beside it, small.
  detail?: ReactNode;
  on: boolean;
}

const list = new Intl.ListFormat('es', { type: 'conjunction' });

export function MultiSelect({
  id,
  label,
  options,
  onToggle,
  empty = 'Elegir',
  disabled = false,
}: {
  id: string;
  label: string;
  options: MultiOption[];
  onToggle: (value: string, on: boolean) => void;
  empty?: string;
  // Only shown: no list, and no × on the chips.
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLButtonElement>(null);
  const on = options.filter((o) => o.on);

  useEscape(
    open,
    useCallback(() => setOpen(false), []),
  );

  const toggle = (option: MultiOption | undefined) => {
    if (option) onToggle(option.value, !option.on);
  };

  return (
    <div className="combo multi">
      <button
        type="button"
        id={id}
        ref={field}
        disabled={disabled}
        role="combobox"
        aria-label={`${label}: ${on.length ? list.format(on.map((o) => o.value)) : 'ninguna'}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={() => setOpen(!open)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) return setOpen(true);

            setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
          } else if (open && (e.key === ' ' || e.key === 'Enter') && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            toggle(options[active]);
          }
        }}
      />
      {/* Over the button, which is the whole field: only the × of a chip takes its own click. */}
      <div className="picked">
        {on.map((o) => (
          <span key={o.value} className="pick">
            <span>{o.value}</span>
            {disabled ? null : (
              <button
                type="button"
                aria-label={`Quitar ${o.value}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onToggle(o.value, false);
                  // The × goes with its chip.
                  field.current?.focus();
                }}
              >
                <Glyph name="close" />
              </button>
            )}
          </span>
        ))}
        {on.length ? null : <span className="m">{empty}</span>}
      </div>
      <Chevron open={open} />
      {open && (
        <div className="combo-list" id={`${id}-list`} role="listbox" aria-label={label} aria-multiselectable="true">
          {options.map((o, i) => (
            <div
              key={o.value}
              id={`${id}-${i}`}
              className={`opt${i === active ? ' on' : ''}`}
              role="option"
              aria-selected={o.on}
              onMouseMove={() => i !== active && setActive(i)}
              onMouseDown={(e) => {
                // The button keeps the focus, so the list stays open.
                e.preventDefault();
                toggle(o);
              }}
            >
              <span className="mark">{o.on ? <Glyph name="check" /> : null}</span>
              <span>{o.value}</span>
              {o.detail && <small>{o.detail}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
