// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Grid,
  type GridColumn,
  type GridHandle,
  type GridProps,
  type GridRow,
} from '../src/index.js';
import { countReads, expectStable, setPlatform, watchMutations } from './support.js';

const columns: GridColumn[] = [
  { key: 'name', label: 'Name', readOnly: true },
  { key: 'qty', label: 'Qty', editable: true, align: 'end' },
  { key: 'note', label: 'Note', editable: true },
];

const makeRows = (count = 3): GridRow[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `r${i + 1}`,
    cells: { name: `Item ${i + 1}`, qty: String(i + 1), note: '' },
  }));

const withCell = (rows: readonly GridRow[], rowKey: string, columnKey: string, text: string) =>
  rows.map((row) =>
    row.key === rowKey ? { ...row, cells: { ...row.cells, [columnKey]: text } } : row,
  );

function setup(overrides: Partial<GridProps> = {}) {
  const handle = createRef<GridHandle>();
  const props: GridProps = {
    label: 'Stock',
    columns,
    rows: makeRows(),
    editorLabel: (cell) => `Edit ${cell.columnKey} of ${cell.rowKey}`,
    ref: handle,
    ...overrides,
  };
  const view = render(<Grid {...props} />);
  const update = (next: Partial<GridProps>) => view.rerender(<Grid {...props} {...next} />);
  const cell = (rowKey: string, columnKey: string) => {
    const row = screen
      .getAllByRole('row')
      .find((candidate) => candidate.textContent.startsWith(`Item ${rowKey.slice(1)}`))!;
    return row.children[columns.findIndex((c) => c.key === columnKey)] as HTMLElement;
  };
  const selected = () => screen.getAllByRole('gridcell', { selected: true });
  return { grid: () => handle.current!, update, cell, selected, root: view.container };
}

/** A grid whose owner stores what was committed, as an app does. */
function Sheet({ format = (text: string) => text }: { format?: (text: string) => string }) {
  const [rows, setRows] = useState(() => makeRows());
  return (
    <Grid
      label="Stock"
      columns={columns}
      rows={rows}
      editorLabel={(cell) => `Edit ${cell.columnKey} of ${cell.rowKey}`}
      onCommit={(cell, text) => setRows(withCell(rows, cell.rowKey, cell.columnKey, format(text)))}
    />
  );
}

function tabStops(): Element[] {
  return Array.from(screen.getByRole('grid').querySelectorAll('[tabindex="0"]'));
}

// Every grid here is mounted the way an app mounts it: inside StrictMode.
beforeAll(() => {
  configure({ reactStrictMode: true });
});
beforeEach(() => setPlatform('Linux'));
afterEach(cleanup);

describe('Grid', () => {
  it('exposes grid roles, counts, indexes and read-only cells', () => {
    const { cell } = setup();
    const grid = screen.getByRole('grid', { name: 'Stock' });
    expect(grid.getAttribute('aria-rowcount')).toBe('4');
    expect(grid.getAttribute('aria-colcount')).toBe('3');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Name',
      'Qty',
      'Note',
    ]);
    const rows = screen.getAllByRole('row');
    expect(rows.map((row) => row.getAttribute('aria-rowindex'))).toEqual(['1', '2', '3', '4']);
    expect(within(rows[2]!).getByRole('gridcell', { name: 'Item 2' })).toBe(cell('r2', 'name'));
    expect(cell('r2', 'qty').getAttribute('aria-colindex')).toBe('2');
    expect(cell('r2', 'qty').dataset.align).toBe('end');
    expect(cell('r2', 'name').getAttribute('aria-readonly')).toBe('true');
    expect(cell('r2', 'qty').hasAttribute('aria-readonly')).toBe(false);
  });

  it('is one Tab stop with a single selected cell', async () => {
    const { cell, selected } = setup();
    expect(selected()).toEqual([cell('r1', 'name')]);
    expect(tabStops()).toEqual([cell('r1', 'name')]);
    await userEvent.tab();
    expect(document.activeElement).toBe(cell('r1', 'name'));
    await userEvent.tab();
    expect(document.activeElement).toBe(document.body);
  });

  it('moves with arrows, Home, End and the primary modifier, and reports the change', async () => {
    const onActiveChange = vi.fn();
    const { grid, cell, selected } = setup({ onActiveChange });
    expect(onActiveChange).not.toHaveBeenCalled();
    act(() => grid().focus());
    await userEvent.keyboard('{ArrowDown}{ArrowRight}');
    expect(selected()).toEqual([cell('r2', 'qty')]);
    expect(document.activeElement).toBe(cell('r2', 'qty'));
    expect(onActiveChange).toHaveBeenCalledTimes(2);
    expect(onActiveChange).toHaveBeenLastCalledWith({ rowKey: 'r2', columnKey: 'qty' });
    await userEvent.keyboard('{End}');
    expect(grid().getActive()).toEqual({ rowKey: 'r2', columnKey: 'note' });
    await userEvent.keyboard('{Home}{ArrowLeft}{ArrowUp}{ArrowUp}');
    expect(grid().getActive()).toEqual({ rowKey: 'r1', columnKey: 'name' });
    await userEvent.keyboard('{Control>}{End}{/Control}');
    expect(grid().getActive()).toEqual({ rowKey: 'r3', columnKey: 'note' });
    await userEvent.keyboard('{ArrowDown}{Control>}{Home}{/Control}');
    expect(selected()).toEqual([cell('r1', 'name')]);
    expect(tabStops()).toEqual([cell('r1', 'name')]);
  });

  it('activates a cell on click', async () => {
    const { cell, selected } = setup();
    await userEvent.click(cell('r3', 'qty'));
    expect(selected()).toEqual([cell('r3', 'qty')]);
    expect(document.activeElement).toBe(cell('r3', 'qty'));
  });

  it('edits with Enter, commits with Enter and moves down', async () => {
    const onCommit = vi.fn();
    const { grid, cell } = setup({ onCommit, editText: () => '=1' });
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('{Enter}');
    const editor = screen.getByRole<HTMLInputElement>('textbox', { name: 'Edit qty of r1' });
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('=1');
    expect(editor.selectionStart).toBe(2);
    await userEvent.keyboard('2{Enter}');
    expect(onCommit).toHaveBeenCalledWith({ rowKey: 'r1', columnKey: 'qty' }, '=12');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(grid().getActive()).toEqual({ rowKey: 'r2', columnKey: 'qty' });
    expect(document.activeElement).toBe(cell('r2', 'qty'));
  });

  it('shows what the owner stored for a commit, and the old text if it stored nothing', async () => {
    const view = render(<Sheet format={(text) => `${text}.00`} />);
    const qty = () => screen.getAllByRole('row')[1]!.children[1]!;
    await userEvent.click(qty());
    await userEvent.keyboard('4{Enter}');
    expect(qty().textContent).toBe('4.00');
    view.unmount();

    const { cell } = setup({ onCommit: vi.fn() });
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('9{Enter}');
    expect(cell('r1', 'qty').textContent).toBe('1');
  });

  it('starts editing on F2, a double click and a typed character, which replaces the value', async () => {
    const { cell } = setup();
    await userEvent.click(cell('r2', 'qty'));
    await userEvent.keyboard('{F2}');
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('2');
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('75');
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('75');
    await userEvent.keyboard('{Escape}');
    await userEvent.dblClick(cell('r2', 'qty'));
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('2');
  });

  it('commits with Tab and Shift+Tab and moves sideways', async () => {
    const onCommit = vi.fn();
    const { grid, cell } = setup({ onCommit });
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('9{Tab}');
    expect(onCommit).toHaveBeenLastCalledWith({ rowKey: 'r1', columnKey: 'qty' }, '9');
    expect(document.activeElement).toBe(cell('r1', 'note'));
    await userEvent.keyboard('x{Shift>}{Tab}{/Shift}');
    expect(onCommit).toHaveBeenLastCalledWith({ rowKey: 'r1', columnKey: 'note' }, 'x');
    expect(grid().getActive()).toEqual({ rowKey: 'r1', columnKey: 'qty' });
  });

  it('cancels with Escape and never edits a read-only or non-editable column', async () => {
    const onCommit = vi.fn();
    const { cell } = setup({ onCommit });
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('{Enter}zzz{Escape}');
    expect(cell('r1', 'qty').textContent).toBe('1');
    expect(document.activeElement).toBe(cell('r1', 'qty'));
    await userEvent.click(cell('r1', 'name'));
    await userEvent.keyboard('{Enter}{F2}a');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('keeps the editor open and invalid when the commit is refused', async () => {
    const onCommit = vi.fn((_cell, text: string) =>
      text === 'bad' ? 'Not a number' : text !== 'no',
    );
    const { cell } = setup({ onCommit });
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('bad{Enter}');
    const editor = screen.getByRole<HTMLInputElement>('textbox');
    expect(editor.getAttribute('aria-invalid')).toBe('true');
    expect(editor.title).toBe('Not a number');
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('bad');
    await userEvent.click(cell('r3', 'note'));
    expect(screen.getByRole('textbox')).toBe(editor);
    expect(cell('r1', 'qty').getAttribute('aria-selected')).toBe('true');
    await userEvent.clear(editor);
    expect(editor.hasAttribute('aria-invalid')).toBe(false);
    await userEvent.type(editor, 'no{Tab}');
    expect(editor.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(editor);
    await userEvent.clear(editor);
    await userEvent.type(editor, '5{Enter}');
    expect(onCommit).toHaveBeenLastCalledWith({ rowKey: 'r1', columnKey: 'qty' }, '5');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('does not commit on the Enter that confirms an input-method composition', () => {
    const onCommit = vi.fn();
    const { cell } = setup({ onCommit });
    fireEvent.click(cell('r1', 'note'));
    fireEvent.keyDown(cell('r1', 'note'), { key: 'Process', keyCode: 229 });
    const editor = screen.getByRole<HTMLInputElement>('textbox');
    expect(editor.value).toBe('');
    expect(document.activeElement).toBe(editor);
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toBe(editor);
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('never rewrites an open editor when its own cell changes; Escape shows the new value', async () => {
    const { update, cell } = setup();
    await userEvent.click(cell('r1', 'qty'));
    await userEvent.keyboard('{Enter}7');
    const editor = screen.getByRole<HTMLInputElement>('textbox');
    editor.setSelectionRange(1, 1);
    fireEvent.compositionStart(editor);
    update({ rows: withCell(withCell(makeRows(), 'r1', 'qty', '100'), 'r2', 'qty', '200') });
    expect(screen.getByRole('textbox')).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('17');
    expect(editor.selectionStart).toBe(1);
    expect(cell('r2', 'qty').textContent).toBe('200');
    fireEvent.compositionEnd(editor);
    await userEvent.keyboard('{Escape}');
    expect(cell('r1', 'qty').textContent).toBe('100');
  });

  it('renders one row for one remote cell change', () => {
    const counted = makeRows(40).map((row) => countReads(row, 'cells'));
    const rows = counted.map((entry) => entry.value);
    const { update, cell } = setup({ rows });
    expect(counted[0]!.reads()).toBeGreaterThan(0);
    counted.forEach((entry) => entry.reset());
    const stop = watchMutations(screen.getByRole('grid'));
    update({ rows: withCell(rows, 'r7', 'note', 'remote') });
    expect(cell('r7', 'note').textContent).toBe('remote');
    expect(stop().every((node) => cell('r7', 'note').contains(node))).toBe(true);
    // Row 7 is a new object. None of the other 39 was read, so none of them rendered.
    const others = counted.filter((_, index) => index !== 6);
    expect(others.reduce((sum, entry) => sum + entry.reads(), 0)).toBe(0);
  });

  it('setActive moves the active cell without taking focus from elsewhere', () => {
    const onActiveChange = vi.fn();
    const { grid, cell, selected } = setup({ onActiveChange });
    act(() => grid().setActive('r3', 'note'));
    expect(selected()).toEqual([cell('r3', 'note')]);
    expect(onActiveChange).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.body);
    act(() => grid().setActive('r9', 'note'));
    expect(grid().getActive()).toEqual({ rowKey: 'r3', columnKey: 'note' });
    act(() => grid().focus());
    act(() => grid().setActive('r1', 'qty'));
    expect(document.activeElement).toBe(cell('r1', 'qty'));
  });

  it('lets onKey take a key before navigation', async () => {
    const onKey = vi.fn((event: { key: string; ctrlKey: boolean }) => {
      return event.key === 'z' && event.ctrlKey;
    });
    const { grid, cell } = setup({ onKey });
    await userEvent.click(cell('r2', 'qty'));
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(onKey).toHaveBeenCalledWith(expect.anything(), { rowKey: 'r2', columnKey: 'qty' });
    expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.keyboard('{ArrowDown}');
    expect(grid().getActive()).toEqual({ rowKey: 'r3', columnKey: 'qty' });
    onKey.mockClear();
    await userEvent.keyboard('{Enter}z');
    expect(onKey).toHaveBeenCalledTimes(1);
  });

  it('replaces and reorders keyed rows, keeping focus and a valid active cell', async () => {
    const { grid, update, cell } = setup();
    const rows = makeRows();
    const focused = cell('r3', 'qty');
    await userEvent.click(focused);
    update({ rows: [rows[2]!, rows[0]!, rows[1]!] });
    expect(document.activeElement).toBe(focused);
    expect(focused.parentElement!.getAttribute('aria-rowindex')).toBe('2');
    update({ rows: [{ key: 'n1', cells: { name: 'New', qty: '0' } }] });
    expect(grid().getActive()).toEqual({ rowKey: 'n1', columnKey: 'name' });
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('2');
    expect(document.activeElement).toBe(screen.getByRole('gridcell', { name: 'New' }));
    update({ columns: columns.slice(0, 2), rows });
    expect(screen.getAllByRole('columnheader')).toHaveLength(2);
    expect(screen.getAllByRole('gridcell', { selected: true })).toHaveLength(1);
  });

  it('closes the editor when its row goes away', async () => {
    const { update, cell } = setup();
    await userEvent.click(cell('r3', 'qty'));
    await userEvent.keyboard('{Enter}');
    update({ rows: makeRows(2) });
    expect(screen.queryByRole('textbox')).toBeNull();
    update({ rows: makeRows(3) });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(cell('r1', 'name'));
  });

  it('adds no nodes or listeners over repeated updates and edits', async () => {
    render(<Sheet />);
    const table = screen.getByRole('grid');
    const qty = () => screen.getAllByRole('row')[1]!.children[1] as HTMLElement;
    await userEvent.click(qty());
    await expectStable(table, async (i) => {
      await userEvent.keyboard(`${i}{Enter}{ArrowUp}{ArrowRight}x{Escape}{ArrowLeft}`);
    });
    expect(qty().textContent).toBe('49');
    expect(qty().childNodes).toHaveLength(1);
    expect(screen.getAllByRole('gridcell', { selected: true })).toEqual([qty()]);
    expect(document.activeElement).toBe(qty());
  });

  it('adds no nodes or listeners over repeated remote updates', async () => {
    const { update, root } = setup();
    await expectStable(root, (i) => {
      update({ rows: withCell(makeRows(), 'r2', 'note', `n${i}`) });
      update({ rows: makeRows().reverse() });
      update({ rows: makeRows() });
    });
  });
});
