// Labelled form fields for dialogs. Each has a visible label tied to its control, and an error
// message tied by aria-describedby (shown as text, not by color alone).
import { useId, type ReactNode } from 'react';

interface FieldFrameProps {
  readonly id: string;
  readonly label: string;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}

function FieldFrame({ id, label, error, children }: FieldFrameProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field__error">
          {error}
        </p>
      )}
    </div>
  );
}

const describedBy = (id: string, error: string | undefined) =>
  error === undefined ? {} : { 'aria-describedby': `${id}-error`, 'aria-invalid': true };

export function TextField({
  label,
  value,
  onChange,
  error,
  autoFocus = false,
  type = 'text',
  autoComplete,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  readonly autoFocus?: boolean;
  /**
   * "email" brings the email keyboard on phones; "password" masks what is typed; "time" is a
   * 24-hour or 12-hour time picker by the browser's locale (its value is always "HH:MM").
   */
  readonly type?: 'text' | 'email' | 'password' | 'time';
  /** What the browser may fill in, such as "email" or "name". */
  readonly autoComplete?: string;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} error={error}>
      <input
        id={id}
        type={type}
        value={value}
        autoFocus={autoFocus}
        {...(autoComplete === undefined ? {} : { autoComplete })}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...describedBy(id, error)}
      />
    </FieldFrame>
  );
}

/**
 * Several lines of text, such as JSON. Spell checking is off unless asked for: by default the
 * text is code, not prose.
 */
export function TextAreaField({
  label,
  value,
  onChange,
  error,
  rows = 6,
  spellCheck = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  readonly rows?: number;
  readonly spellCheck?: boolean;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} error={error}>
      <textarea
        id={id}
        rows={rows}
        spellCheck={spellCheck}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...describedBy(id, error)}
      />
    </FieldFrame>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  error,
  disabled = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly min: number;
  readonly max: number;
  readonly error?: string | undefined;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} error={error}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...describedBy(id, error)}
      />
    </FieldFrame>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label}>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

export function CheckboxField({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="field field--checkbox">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

/** A file picker; `onChange` gets the picked file, or undefined when the pick is cleared. */
export function FileField({
  label,
  accept,
  onChange,
  error,
}: {
  readonly label: string;
  /** File types the picker offers, as the input's accept attribute. */
  readonly accept: string;
  readonly onChange: (file: File | undefined) => void;
  readonly error?: string | undefined;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} error={error}>
      <input
        id={id}
        type="file"
        accept={accept}
        onChange={(event) => {
          onChange(event.target.files?.[0]);
        }}
        {...describedBy(id, error)}
      />
    </FieldFrame>
  );
}

export function ColorField({
  label,
  value,
  onChange,
  disabled = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label}>
      <input
        id={id}
        type="color"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </FieldFrame>
  );
}
