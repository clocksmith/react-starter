import { memo, useCallback } from 'react';
import { useLatest } from './hooks.js';

export type ToggleOption<T extends string = string> = {
  readonly value: T;
  readonly label: string;
};

export type ToggleGroupProps<T extends string = string> = {
  readonly label: string;
  readonly options: readonly ToggleOption<T>[];
  /** The option whose button is pressed. */
  readonly value: T;
  /** Called when a button other than the pressed one is activated. */
  readonly onChange: (value: T) => void;
};

/** A labelled group of buttons, exactly one of which is pressed. */
export function ToggleGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: ToggleGroupProps<T>) {
  return (
    <div className="ui-toggle-group" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="ui-toggle"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export type StatusProps = {
  /** The accessible name of the readout, and the visible caption beside it. */
  readonly label: string;
  readonly value: string | number;
  /** Shows the value alone. The name is unchanged. */
  readonly hideLabel?: boolean;
};

/**
 * A live readout such as a count. Assistive technology announces the new value when it changes.
 * The `role="status"` node holds exactly the value.
 */
export function Status({ label, value, hideLabel = false }: StatusProps) {
  return (
    <p className="ui-status">
      {/* Hidden from assistive technology because the readout already carries the name. */}
      <span className="ui-status-label" aria-hidden="true" hidden={hideLabel}>
        {label}
      </span>
      <span className="ui-status-value" role="status" aria-label={label}>
        {value}
      </span>
    </p>
  );
}

export type SelectableItem = {
  readonly key: string;
  readonly label: string;
  /** A second, quieter line. Shown, but not part of the accessible name. */
  readonly detail?: string | undefined;
  /** A short state such as "unread". Shown as a badge and appended to the accessible name. */
  readonly marker?: string | undefined;
};

export type SelectableListProps = {
  readonly label: string;
  readonly items: readonly SelectableItem[];
  /** The item marked `aria-current="true"`, if any. */
  readonly currentKey?: string | undefined;
  readonly onSelect: (key: string) => void;
};

type RowProps = {
  readonly item: SelectableItem;
  readonly current: boolean;
  readonly onSelect: (key: string) => void;
};

const sameRow = (a: RowProps, b: RowProps) =>
  a.current === b.current &&
  a.onSelect === b.onSelect &&
  (a.item === b.item ||
    (a.item.key === b.item.key &&
      a.item.label === b.item.label &&
      a.item.detail === b.item.detail &&
      a.item.marker === b.item.marker));

/** Compared by content, so a list rebuilt with equal items renders no row again. */
const SelectableRow = memo(function SelectableRow({ item, current, onSelect }: RowProps) {
  const { key, label, detail, marker } = item;
  return (
    <li className="ui-list-item">
      <button
        type="button"
        className="ui-list-button"
        aria-label={marker ? `${label} ${marker}` : label}
        aria-current={current ? 'true' : undefined}
        onClick={() => onSelect(key)}
      >
        <span className="ui-list-text">
          <span className="ui-list-label">{label}</span>
          <span className="ui-list-detail">{detail}</span>
        </span>
        <span className="ui-list-marker">{marker}</span>
      </button>
    </li>
  );
}, sameRow);

/**
 * A labelled list of choices, one of which may be current. Rows are keyed and memoised: changing
 * one item renders one row, and a reorder moves the existing buttons, so focus stays on the item
 * that had it (React puts focus back on an element it had to move).
 */
export function SelectableList({ label, items, currentKey, onSelect }: SelectableListProps) {
  const latest = useLatest(onSelect);
  // One stable function for every row, so a new `onSelect` each render does not defeat the memo.
  const select = useCallback((key: string) => latest.current(key), [latest]);
  return (
    <ul className="ui-list" role="list" aria-label={label}>
      {items.map((item) => (
        <SelectableRow
          key={item.key}
          item={item}
          current={item.key === currentKey}
          onSelect={select}
        />
      ))}
    </ul>
  );
}
