import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { page } from '../i18n/index.ts';
import { IconClose } from './icons.tsx';

export interface Option<T> {
  value: T;
  label: ComponentChildren;
  /** Read out instead of the label when that is only a symbol. */
  name?: string;
  disabled?: boolean;
}

/** One out of a few, all visible at once. */
export function Choice<T extends string | number>({ label, hideLabel, value, options, onChange }: {
  label: string;
  hideLabel?: boolean;
  value: T | null;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset class="choice">
      <legend class={hideLabel ? 'visually-hidden' : ''}>{label}</legend>
      <div class="choice__row">
        {options.map((option) => (
          <label key={option.value} class="choice__item" title={option.name}>
            <input
              type="radio" name={name} checked={option.value === value} disabled={option.disabled} aria-label={option.name}
              // A radio that is already on does not report a change, but choosing it again should still count.
              onClick={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Slider({ label, value, min, max, step = 1, show, onInput, onDone }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Text for the current value. */
  show?: string;
  onInput: (value: number) => void;
  onDone?: () => void;
}) {
  const id = useId();
  return (
    <div class="slider">
      <label for={id}>{label}</label>
      <output for={id}>{show ?? value}</output>
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={show}
        onInput={(event) => onInput(event.currentTarget.valueAsNumber)} onChange={onDone}
      />
    </div>
  );
}

/** A number that takes effect once it is complete, not while it is being typed. */
export function NumberField({ label, value, min, max, step = 1, unit, onCommit }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onCommit: (value: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const typed = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(typed)) onCommit(Math.min(max, Math.max(min, typed)));
  };
  return (
    <div class="number">
      <label for={id}>{label}</label>
      <span>
        <input
          id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={draft ?? value}
          onInput={(event) => {
            setDraft(event.currentTarget.value);
            // The arrows of the field are finished values.
            if (!(event as unknown as InputEvent).inputType) onCommit(Math.min(max, Math.max(min, event.currentTarget.valueAsNumber || min)));
          }}
          onBlur={commit} onKeyDown={(event) => event.key === 'Enter' && commit()}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </span>
    </div>
  );
}

export const COLORS = ['#f0642d', '#e03131', '#f2b705', '#007a55', '#1971c2', '#ffffff', '#141414'] as const;

export function Swatches({ label, names, value, onChange }: { label: string; names: readonly string[]; value: string; onChange: (color: string) => void }) {
  const name = useId();
  const own = !COLORS.includes(value as (typeof COLORS)[number]);
  return (
    <fieldset class="choice">
      <legend>{label}</legend>
      <div class="swatches">
        {COLORS.map((color, i) => (
          <label key={color} class="swatches__item" style={`--color:${color}`} title={names[i]}>
            <input type="radio" name={name} checked={color === value} aria-label={names[i]} onClick={() => onChange(color)} />
            <span />
          </label>
        ))}
        <label class={`swatches__own ${own ? 'swatches__own--on' : ''}`} style={`--color:${value}`} title={names[COLORS.length]}>
          <input type="color" value={value} aria-label={names[COLORS.length]} onInput={(event) => onChange(event.currentTarget.value)} />
        </label>
      </div>
    </fieldset>
  );
}

export function Dialog({ title, onClose, locked, class: className = '', children }: {
  title: string;
  onClose: () => void;
  /** While something is running, a stray click or Escape does not close it. */
  locked?: boolean;
  class?: string;
  children: ComponentChildren;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = dialog.current!;
    const before = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      before?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={dialog} class={`dialog ${className}`} aria-labelledby={id}
      onCancel={(event) => {
        // Closing is up to the owner, so that its state and the element never disagree.
        event.preventDefault();
        if (!locked) onClose();
      }}
      onPointerDown={(event) => {
        if (event.target === dialog.current && !locked) onClose();
      }}
    >
      <div class="dialog__box">
        <header class="dialog__head">
          <h2 id={id}>{title}</h2>
          <button type="button" class="icon-btn" aria-label={page.value.a11y.close} title={page.value.a11y.close} disabled={locked} onClick={onClose}><IconClose /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
