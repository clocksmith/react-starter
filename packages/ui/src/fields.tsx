import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { ActionButton } from './actionButton.js';
import { isComposingKey, isPrimaryModifier } from './keys.js';

type TextControl = HTMLInputElement | HTMLTextAreaElement;

/** Writes `value` into a field that holds something else, keeping a focused field's selection. */
function writeValue(field: TextControl, value: string): void {
  if (field.value === value) return;
  if (field.ownerDocument.activeElement !== field) {
    field.value = value;
    return;
  }
  const { selectionStart, selectionEnd, selectionDirection } = field;
  field.value = value;
  if (selectionStart === null || selectionEnd === null) return;
  const clamp = (offset: number) => Math.min(offset, value.length);
  field.setSelectionRange(clamp(selectionStart), clamp(selectionEnd), selectionDirection ?? 'none');
}

/**
 * The text of a field belongs to the browser while someone types in it. The field is rendered
 * uncontrolled and the outside `value` is written to it after a render only when the two differ,
 * and never during an input-method composition. A render that agrees with the field therefore
 * touches nothing: focus, caret, selection and composition all survive.
 */
function useFieldValue<E extends TextControl>(value: string, outer?: RefObject<E | null>) {
  const inner = useRef<E>(null);
  const ref = outer ?? inner;
  const composing = useRef(false);
  // React applies a changed `defaultValue` to an untouched field, so it is given only once.
  const [initial] = useState(value);
  useLayoutEffect(() => {
    if (ref.current && !composing.current) writeValue(ref.current, value);
  });
  return {
    ref,
    composing,
    bind: {
      ref,
      defaultValue: initial,
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
    },
  };
}

type FieldText = {
  readonly label: string;
  /** Hides the label visually. It is still the control's accessible name. */
  readonly hideLabel?: boolean;
  readonly hint?: string | undefined;
  readonly errorMessage?: string | undefined;
};

/** The label, hint and error wiring shared by the text field and the composer. */
function useFieldParts(id: string, { label, hideLabel, hint, errorMessage }: FieldText) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return {
    described: {
      'aria-describedby':
        [hint ? hintId : '', errorMessage ? errorId : ''].filter(Boolean).join(' ') || undefined,
      'aria-invalid': errorMessage ? (true as const) : undefined,
    },
    labelNode: (
      <label className="ui-label" htmlFor={id} data-hidden={hideLabel ? 'true' : undefined}>
        {label}
      </label>
    ),
    notes: (
      <>
        <p id={hintId} className="ui-hint">
          {hint}
        </p>
        {/* Always in the document so the first message is announced too. */}
        <p id={errorId} className="ui-error" role="status" aria-live="polite">
          {errorMessage}
        </p>
      </>
    ),
  };
}

export type TextFieldProps = FieldText & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: 'text' | 'search';
  readonly placeholder?: string;
  /** Escape empties a non-empty field and reports `''` through `onChange`. */
  readonly clearOnEscape?: boolean;
  readonly disabled?: boolean;
  /** Receives the `input`, for moving focus to it. */
  readonly inputRef?: RefObject<HTMLInputElement | null>;
};

/** A labelled single-line input. The caller owns the text; typing is never disturbed by a render. */
export function TextField(props: TextFieldProps) {
  const { value, onChange, type = 'text', placeholder, clearOnEscape, disabled, inputRef } = props;
  const id = useId();
  const { ref, bind } = useFieldValue(value, inputRef);
  const { described, labelNode, notes } = useFieldParts(id, props);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const input = ref.current;
    if (event.key !== 'Escape' || !clearOnEscape || isComposingKey(event)) return;
    if (!input || input.value === '') return;
    event.preventDefault();
    input.value = '';
    onChange('');
  };
  return (
    <div className="ui-field">
      {labelNode}
      <input
        {...bind}
        {...described}
        id={id}
        className="ui-input"
        type={type}
        autoComplete="off"
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {notes}
    </div>
  );
}

export type ComposerProps = FieldText & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Called by the button and by the primary modifier + Enter, only while submitting is allowed. */
  readonly onSubmit: () => void;
  readonly submitLabel: string;
  /** Button text while `pending`. Defaults to `submitLabel`. */
  readonly pendingLabel?: string;
  /** Default true. */
  readonly canSubmit?: boolean;
  /** A submit is in flight: the button is disabled and marked busy. The text stays editable. */
  readonly pending?: boolean;
  readonly placeholder?: string;
  readonly rows?: number;
  /** Receives the `textarea`, for moving focus to it. */
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
};

/**
 * A labelled textarea with a submit button. Cmd+Enter (Apple platforms) or Ctrl+Enter (elsewhere)
 * submits. Nothing submits while an input method is composing. To empty the field after a
 * submit, set `value` to `''`.
 */
export function Composer(props: ComposerProps) {
  const { value, onChange, onSubmit, submitLabel, pendingLabel = submitLabel } = props;
  const { canSubmit = true, pending = false, placeholder, rows = 3, inputRef } = props;
  const id = useId();
  const { composing, bind } = useFieldValue(value, inputRef);
  const { described, labelNode, notes } = useFieldParts(id, props);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !isPrimaryModifier(event)) return;
    if (composing.current || isComposingKey(event)) return;
    event.preventDefault();
    if (canSubmit && !pending) onSubmit();
  };
  return (
    <div className="ui-field ui-composer">
      {labelNode}
      <textarea
        {...bind}
        {...described}
        id={id}
        className="ui-textarea"
        rows={rows}
        placeholder={placeholder}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {notes}
      <ActionButton
        label={submitLabel}
        pendingLabel={pendingLabel}
        onPress={canSubmit ? onSubmit : undefined}
        pending={pending}
      />
    </div>
  );
}
