import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { shallowEqual } from './hooks.js';
import { isComposingKey, isPrimaryModifier } from './keys.js';

export type GridColumn = {
  readonly key: string;
  readonly label: string;
  /** Cells in this column can be edited. Default false. */
  readonly editable?: boolean;
  /** Marks the column's cells `aria-readonly="true"` and refuses editing even when `editable`. */
  readonly readOnly?: boolean;
  /** `end` right-aligns the column, for numbers. */
  readonly align?: 'start' | 'end';
};

export type GridRow = {
  readonly key: string;
  /** Displayed text by column key. A missing column shows as empty. */
  readonly cells: Readonly<Record<string, string>>;
};

export type GridCell = { readonly rowKey: string; readonly columnKey: string };

export type GridHandle = {
  /** Moves the active cell. Focus follows only if it was already inside the grid. */
  setActive(rowKey: string, columnKey: string): void;
  getActive(): GridCell | null;
  /** Focuses the open editor, or else the active cell. */
  focus(): void;
};

export type GridProps = {
  readonly label: string;
  /** Keep this array the same between renders (a constant or `useMemo`), or every row renders. */
  readonly columns: readonly GridColumn[];
  /** Rows are memoised by key and cell text: changing one cell renders one row. */
  readonly rows: readonly GridRow[];
  /** Accessible name of the in-cell editor, such as "Edit Price, row 3". */
  readonly editorLabel: (cell: GridCell) => string;
  /** Text the editor opens with on Enter or F2. Defaults to the displayed text. */
  readonly editText?: (cell: GridCell) => string;
  /**
   * Store the typed text, so that `rows` shows it. Return `false` or an error message to refuse
   * it: the editor then stays open and is marked invalid.
   */
  readonly onCommit?: (cell: GridCell, text: string) => boolean | string | void;
  readonly onActiveChange?: (cell: GridCell) => void;
  /**
   * Sees every key pressed on a cell (not inside the editor) before the grid acts on it. Return
   * `true` or call `preventDefault` to take the key, for shortcuts such as undo.
   */
  readonly onKey?: (event: KeyboardEvent<HTMLTableElement>, cell: GridCell) => boolean | void;
  readonly ref?: Ref<GridHandle>;
};

type Editing = {
  readonly cell: GridCell;
  /** What the editor opened with. The input is uncontrolled from then on. */
  readonly initial: string;
  readonly label: string;
  /** Set by a refused commit: `true`, or the message to show. */
  readonly invalid?: string | true;
};

const sameCell = (a: GridCell | null, b: GridCell | null) =>
  a?.rowKey === b?.rowKey && a?.columnKey === b?.columnKey;
const clamp = (index: number, length: number) => Math.max(0, Math.min(length - 1, index));

type EditorProps = {
  readonly editing: Editing;
  readonly inputRef: RefObject<HTMLInputElement | null>;
};

/** Takes focus when it opens. Nothing writes to it afterwards, so typing is never disturbed. */
function GridEditor({ editing, inputRef }: EditorProps) {
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [inputRef]);
  return (
    <input
      ref={inputRef}
      type="text"
      className="ui-grid-editor"
      defaultValue={editing.initial}
      autoComplete="off"
      spellCheck={false}
      aria-label={editing.label}
      aria-invalid={editing.invalid ? true : undefined}
      title={typeof editing.invalid === 'string' ? editing.invalid : undefined}
    />
  );
}

type RowProps = {
  readonly row: GridRow;
  readonly index: number;
  readonly columns: readonly GridColumn[];
  /** The active column when the active cell is in this row. */
  readonly activeColumn: string | null;
  /** The open editor when it is in this row. */
  readonly editing: Editing | null;
  readonly inputRef: RefObject<HTMLInputElement | null>;
};

const sameRow = (a: RowProps, b: RowProps) =>
  a.index === b.index &&
  a.columns === b.columns &&
  a.activeColumn === b.activeColumn &&
  a.editing === b.editing &&
  (a.row === b.row || (a.row.key === b.row.key && shallowEqual(a.row.cells, b.row.cells)));

const GridRowView = memo(function GridRowView(props: RowProps) {
  const { row, index, columns, activeColumn, editing, inputRef } = props;
  return (
    <tr role="row" aria-rowindex={index + 2}>
      {columns.map((column, columnIndex) => {
        const active = column.key === activeColumn;
        return (
          <td
            key={column.key}
            role="gridcell"
            tabIndex={active ? 0 : -1}
            aria-colindex={columnIndex + 1}
            aria-selected={active}
            aria-readonly={column.readOnly ? 'true' : undefined}
            data-align={column.align === 'end' ? 'end' : undefined}
          >
            {editing?.cell.columnKey === column.key ? (
              <GridEditor editing={editing} inputRef={inputRef} />
            ) : (
              (row.cells[column.key] ?? '')
            )}
          </td>
        );
      })}
    </tr>
  );
}, sameRow);

/**
 * An ARIA grid with one active cell and in-cell editing. The grid is a single Tab stop; arrows,
 * Home and End move the active cell. Enter, F2 or a typed character opens the editor; Enter and
 * Tab commit, Escape cancels. The caller owns the data: a cell shows what `rows` says, and a
 * change to `rows` while an editor is open never touches the editor (Escape then shows the new
 * value). Every row is in the document: there is no windowing.
 */
export function Grid(props: GridProps) {
  const { label, columns, rows, ref } = props;
  const table = useRef<HTMLTableElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<GridCell | null>(null);
  const [opened, setEditing] = useState<Editing | null>(null);
  const composing = useRef(false);
  /** Focus was last seen inside the grid. A removed cell does not report losing it. */
  const focusInside = useRef(false);
  /** The user moved the active cell or closed the editor: focus must follow after the render. */
  const moveFocus = useRef(false);

  const rowIndex = (cell: GridCell | null) => rows.findIndex((row) => row.key === cell?.rowKey);
  const columnIndex = (cell: GridCell | null) =>
    columns.findIndex((column) => column.key === cell?.columnKey);
  const exists = (cell: GridCell | null) => rowIndex(cell) >= 0 && columnIndex(cell) >= 0;
  const first = rows[0] && columns[0] ? { rowKey: rows[0].key, columnKey: columns[0].key } : null;
  // The chosen cell can vanish with its row or column; the first cell is then the active one.
  const active = exists(chosen) ? chosen : first;
  const editing = opened && sameCell(opened.cell, active) ? opened : null;
  if (opened && !editing) setEditing(null);

  const cellElement = (cell: GridCell | null) =>
    table.current?.tBodies[0]?.rows[rowIndex(cell)]?.cells[columnIndex(cell)];
  const cellFrom = (target: EventTarget): GridCell | null => {
    const cell = (target as Element).closest('td');
    const row = cell?.parentElement as HTMLTableRowElement | null | undefined;
    const rowKey = row ? rows[row.sectionRowIndex]?.key : undefined;
    const columnKey = cell ? columns[cell.cellIndex]?.key : undefined;
    return rowKey !== undefined && columnKey !== undefined ? { rowKey, columnKey } : null;
  };

  const focus = () => (input.current ?? cellElement(active))?.focus();
  const select = (cell: GridCell) => {
    moveFocus.current = true;
    setChosen(cell);
  };
  const moveTo = (row: number, column: number) => {
    const rowKey = rows[clamp(row, rows.length)]?.key;
    const columnKey = columns[clamp(column, columns.length)]?.key;
    if (rowKey !== undefined && columnKey !== undefined) select({ rowKey, columnKey });
  };

  /** Opens the editor on the active cell. `typed` replaces the value; otherwise it is edited. */
  const startEditing = (typed?: string): boolean => {
    const column = columns[columnIndex(active)];
    if (!active || editing || !column?.editable || column.readOnly) return false;
    const shown = rows[rowIndex(active)]?.cells[column.key] ?? '';
    const initial = typed ?? props.editText?.(active) ?? shown;
    composing.current = false;
    setEditing({ cell: active, initial, label: props.editorLabel(active) });
    return true;
  };
  const stopEditing = () => {
    composing.current = false;
    moveFocus.current = true;
    setEditing(null);
  };
  /** Returns true when no editor remains open. */
  const commit = (): boolean => {
    if (!editing || !input.current) return true;
    const verdict = props.onCommit?.(editing.cell, input.current.value);
    if (verdict === false || typeof verdict === 'string') {
      setEditing({ ...editing, invalid: verdict === false ? true : verdict });
      return false;
    }
    stopEditing();
    return true;
  };

  const editingKey = (event: KeyboardEvent<HTMLTableElement>) => {
    // Keys that belong to an input method, including the Enter that confirms it, are not ours.
    if (composing.current || isComposingKey(event)) return;
    const [row, column] = [rowIndex(active), columnIndex(active)];
    if (event.key === 'Escape') {
      event.preventDefault();
      stopEditing();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (!commit()) return;
      if (event.key === 'Enter') moveTo(row + 1, column);
      else moveTo(row, column + (event.shiftKey ? -1 : 1));
    }
  };

  const navigationKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const [row, column] = [rowIndex(active), columnIndex(active)];
    const { key } = event;
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (key === 'Home' || key === 'End') {
      const whole = isPrimaryModifier(event);
      if (event.altKey || event.shiftKey || (modified && !whole)) return;
      event.preventDefault();
      const last = key === 'End';
      moveTo(whole ? (last ? rows.length - 1 : 0) : row, last ? columns.length - 1 : 0);
    } else if (key.startsWith('Arrow')) {
      if (modified || event.shiftKey) return;
      event.preventDefault();
      if (key === 'ArrowUp') moveTo(row - 1, column);
      else if (key === 'ArrowDown') moveTo(row + 1, column);
      else moveTo(row, column + (key === 'ArrowLeft' ? -1 : 1));
    } else if (key === 'Enter' || key === 'F2') {
      if (modified) return;
      event.preventDefault();
      startEditing();
    } else if (isComposingKey(event) || key === 'Process' || key === 'Dead') {
      // Let the input method deliver its text into a new, empty editor.
      startEditing('');
    } else if ([...key].length === 1 && (!modified || event.getModifierState('AltGraph'))) {
      if (startEditing(key)) event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (event.defaultPrevented) return;
    if (editing) {
      if (event.target === input.current) editingKey(event);
    } else if (active && cellFrom(event.target)) {
      if (props.onKey?.(event, active) === true || event.defaultPrevented) return;
      navigationKey(event);
    }
  };

  const activate = (target: EventTarget) => {
    const next = cellFrom(target);
    if (!next || target === input.current) return;
    if (sameCell(active, next)) focus();
    else if (commit()) select(next);
  };

  const setActive = (rowKey: string, columnKey: string) => {
    const next = { rowKey, columnKey };
    if (!exists(next) || (!sameCell(active, next) && !commit())) return;
    setChosen(next);
    const element = table.current;
    moveFocus.current = element?.contains(element.ownerDocument.activeElement) ?? false;
  };
  useImperativeHandle(ref, () => ({ setActive, getActive: () => active, focus }));

  useLayoutEffect(() => {
    const element = table.current;
    if (!element) return;
    const lost = focusInside.current && !element.contains(element.ownerDocument.activeElement);
    if (moveFocus.current || lost) focus();
    moveFocus.current = false;
  });

  const { onActiveChange } = props;
  // `undefined` until the first effect, so mounting reports nothing, also under StrictMode.
  const reported = useRef<GridCell | null | undefined>(undefined);
  useEffect(() => {
    const last = reported.current;
    reported.current = active;
    if (active && last !== undefined && !sameCell(active, last)) onActiveChange?.(active);
  });

  return (
    <table
      ref={table}
      role="grid"
      className="ui-grid"
      aria-label={label}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length}
      onKeyDown={onKeyDown}
      // The click moves focus by hand, so a refused commit can keep it in the editor.
      onMouseDown={(event) => {
        if (event.target !== input.current && cellFrom(event.target)) event.preventDefault();
      }}
      onClick={(event) => activate(event.target)}
      onDoubleClick={(event) => {
        if (sameCell(cellFrom(event.target), active)) startEditing();
      }}
      onFocus={(event) => {
        focusInside.current = true;
        if (event.target.tagName !== 'TD') return;
        const cell = cellFrom(event.target);
        if (editing) focus();
        else if (cell && !sameCell(cell, active)) setChosen(cell);
      }}
      onBlur={(event) => {
        focusInside.current = event.currentTarget.contains(event.relatedTarget);
      }}
      onInput={() => {
        if (editing?.invalid) setEditing({ ...editing, invalid: undefined });
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
    >
      <thead>
        <tr role="row" aria-rowindex={1}>
          {columns.map((column, index) => (
            <th
              key={column.key}
              role="columnheader"
              scope="col"
              aria-colindex={index + 1}
              data-align={column.align === 'end' ? 'end' : undefined}
            >
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <GridRowView
            key={row.key}
            row={row}
            index={index}
            columns={columns}
            activeColumn={active?.rowKey === row.key ? active.columnKey : null}
            editing={editing?.cell.rowKey === row.key ? editing : null}
            inputRef={input}
          />
        ))}
      </tbody>
    </table>
  );
}
