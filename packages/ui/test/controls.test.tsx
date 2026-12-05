// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Composer,
  Log,
  SelectableList,
  SplitLayout,
  Status,
  TextField,
  ToggleGroup,
  isComposingKey,
  isPrimaryModifier,
  type ComposerProps,
  type LogEntry,
  type LogHandle,
  type SelectableItem,
  type TextFieldProps,
} from '../src/index.js';
import { countReads, expectStable, fakeScroll, setPlatform, watchMutations } from './support.js';

// Every component here is mounted the way an app mounts it: inside StrictMode.
beforeAll(() => {
  configure({ reactStrictMode: true });
});
beforeEach(() => setPlatform('Linux x86_64'));
afterEach(cleanup);

describe('isPrimaryModifier and isComposingKey', () => {
  it('uses Ctrl off Apple platforms and Cmd on them', () => {
    // Dispatched on a real node, so the platform is read from that node's own window.
    const key = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', init);
      document.body.dispatchEvent(event);
      return event;
    };
    expect(isPrimaryModifier(key({ ctrlKey: true }))).toBe(true);
    expect(isPrimaryModifier(key({ metaKey: true }))).toBe(false);
    setPlatform('MacIntel');
    expect(isPrimaryModifier(key({ metaKey: true }))).toBe(true);
    expect(isPrimaryModifier(key({ ctrlKey: true }))).toBe(false);
    expect(isPrimaryModifier(key({}))).toBe(false);
  });

  it('recognises keys that belong to an input method, on native and React events', () => {
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
    expect(isComposingKey(new KeyboardEvent('keydown', { isComposing: true }))).toBe(true);
    expect(isComposingKey(new KeyboardEvent('keydown', { keyCode: 229 }))).toBe(true);
    expect(isComposingKey({ keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true);
  });
});

describe('TextField', () => {
  function setup(overrides: Partial<TextFieldProps> = {}) {
    const onChange = vi.fn();
    const props: TextFieldProps = { label: 'Search', value: '', onChange, ...overrides };
    const view = render(<TextField {...props} />);
    const update = (next: Partial<TextFieldProps>) =>
      view.rerender(<TextField {...props} {...next} />);
    return { update, onChange, root: view.container };
  }

  it('is named by its label, also when the label is hidden, and reports typing', async () => {
    const { update, onChange } = setup({ type: 'search', hideLabel: true });
    const input = screen.getByRole('searchbox', { name: 'Search' });
    await userEvent.type(input, 'ab');
    expect(onChange).toHaveBeenLastCalledWith('ab');
    update({ type: 'text', hideLabel: false, value: 'ab' });
    expect(screen.getByRole('textbox', { name: 'Search' })).toBe(input);
  });

  it('keeps focus and caret when the value is updated from outside', () => {
    const { update } = setup({ value: 'hello' });
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search' });
    input.focus();
    input.setSelectionRange(2, 2);
    update({ value: 'hello world' });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('hello world');
    expect(input.selectionStart).toBe(2);
  });

  it('does not write to the field when a render agrees with it, or during a composition', async () => {
    const writes = vi.fn();
    function Owner() {
      const [value, setValue] = useState('hello');
      return <TextField label="Search" value={value} onChange={setValue} />;
    }
    render(<Owner />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search' });
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => native.get!.call(input) as string,
      set: (next: string) => {
        writes(next);
        native.set!.call(input, next);
      },
    });
    // Typed in the middle: each key renders the owner again, and the caret must not jump.
    await userEvent.type(input, 'XY', { initialSelectionStart: 2, initialSelectionEnd: 2 });
    expect(input.value).toBe('heXYllo');
    expect(input.selectionStart).toBe(4);
    expect(writes).not.toHaveBeenCalled();
  });

  it('leaves a composition alone and applies the outside value once it has ended', () => {
    const { update } = setup({ value: 'ka' });
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search' });
    fireEvent.compositionStart(input);
    update({ value: 'replaced' });
    expect(input.value).toBe('ka');
    fireEvent.compositionEnd(input);
    update({ value: 'replaced' });
    expect(input.value).toBe('replaced');
  });

  it('clears on Escape only when asked to', async () => {
    const { update, onChange } = setup({ value: 'abc' });
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search' });
    await userEvent.type(input, '{Escape}');
    expect(input.value).toBe('abc');
    update({ value: 'abc', clearOnEscape: true });
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(input.value).toBe('abc');
    await userEvent.type(input, '{Escape}');
    expect(input.value).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('describes the input with its hint and error', () => {
    const { update } = setup({ hint: 'By title' });
    const input = screen.getByRole('textbox', { name: 'Search' });
    expect(input.getAttribute('aria-describedby')).toBe(screen.getByText('By title').id);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    update({ hint: 'By title', errorMessage: 'Too short' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(
      `${screen.getByText('By title').id} ${screen.getByText('Too short').id}`,
    );
    expect(screen.getByText('Too short').getAttribute('role')).toBe('status');
  });

  it('adds no nodes or listeners over repeated updates', async () => {
    const { update, root } = setup();
    await expectStable(root, (i) => update({ value: `v${i % 3}`, hint: 'h' }));
  });
});

describe('Composer', () => {
  function setup(overrides: Partial<ComposerProps> = {}) {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const props: ComposerProps = {
      label: 'Reply',
      value: 'hi',
      submitLabel: 'Send',
      pendingLabel: 'Sending',
      onChange,
      onSubmit,
      ...overrides,
    };
    const view = render(<Composer {...props} />);
    const update = (next: Partial<ComposerProps>) =>
      view.rerender(<Composer {...props} {...next} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' });
    return { update, onSubmit, onChange, input, root: view.container };
  }

  it('submits from the button and from the platform modifier with Enter', async () => {
    const { onSubmit, input } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await userEvent.type(input, '{Control>}{Enter}{/Control}');
    expect(onSubmit).toHaveBeenCalledTimes(2);
    await userEvent.type(input, '{Meta>}{Enter}{/Meta}');
    await userEvent.type(input, '{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(2);
    setPlatform('MacIntel');
    await userEvent.type(input, '{Meta>}{Enter}{/Meta}');
    expect(onSubmit).toHaveBeenCalledTimes(3);
    await userEvent.type(input, '{Control>}{Enter}{/Control}');
    expect(onSubmit).toHaveBeenCalledTimes(3);
  });

  it('disables the button and ignores the shortcut when it cannot submit or is pending', async () => {
    const { update, onSubmit, input } = setup({ canSubmit: false });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(button.disabled).toBe(true);
    await userEvent.type(input, '{Control>}{Enter}{/Control}');
    update({ canSubmit: true, pending: true });
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Sending');
    expect(button.getAttribute('aria-busy')).toBe('true');
    await userEvent.type(input, '{Control>}{Enter}{/Control}');
    expect(onSubmit).not.toHaveBeenCalled();
    update({ canSubmit: true });
    expect(button.disabled).toBe(false);
  });

  it('never submits during an input-method composition', () => {
    const { onSubmit, input } = setup();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, keyCode: 229 });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('leaves focus, selection and a composition alone on an outside value update', () => {
    const { update, input } = setup({ value: 'hello' });
    input.focus();
    input.setSelectionRange(1, 3);
    update({ value: 'hello there' });
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    fireEvent.compositionStart(input);
    update({ value: 'replaced' });
    expect(input.value).toBe('hello there');
    fireEvent.compositionEnd(input);
    update({ value: 'replaced' });
    expect(input.value).toBe('replaced');
  });

  it('keeps the draft while typing and empties when the owner clears it after a submit', async () => {
    function Owner() {
      const [draft, setDraft] = useState('');
      const [sent, setSent] = useState<string[]>([]);
      const submit = () => {
        setSent([...sent, draft]);
        setDraft('');
      };
      return (
        <>
          <Composer
            label="Reply"
            value={draft}
            onChange={setDraft}
            onSubmit={submit}
            submitLabel="Send"
            canSubmit={draft.trim() !== ''}
          />
          <p>sent: {sent.join('|')}</p>
        </>
      );
    }
    render(<Owner />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true);
    await userEvent.type(input, 'one{Control>}{Enter}{/Control}two');
    expect(screen.getByText('sent: one')).toBeTruthy();
    expect(input.value).toBe('two');
    expect(document.activeElement).toBe(input);
  });

  it('adds no nodes or listeners over repeated updates', async () => {
    const { update, root } = setup();
    await expectStable(root, (i) =>
      update({ value: `v${i}`, pending: i % 2 === 0, canSubmit: i % 3 !== 0 }),
    );
  });
});

describe('ToggleGroup', () => {
  const options = [
    { value: 'all', label: 'All' },
    { value: 'unread', label: 'Unread' },
  ] as const;

  it('keeps exactly one button pressed and reports a new choice', async () => {
    const onChange = vi.fn();
    const group = (value: 'all' | 'unread') => (
      <ToggleGroup label="Filter" options={options} value={value} onChange={onChange} />
    );
    const { rerender } = render(group('all'));
    const root = screen.getByRole('group', { name: 'Filter' });
    const unread = within(root).getByRole('button', { name: 'Unread' });
    expect(within(root).getByRole('button', { pressed: true }).textContent).toBe('All');
    await userEvent.click(within(root).getByRole('button', { name: 'All' }));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(unread);
    expect(onChange).toHaveBeenCalledWith('unread');
    rerender(group('unread'));
    expect(within(root).getAllByRole('button', { pressed: true })).toEqual([unread]);
    expect(document.activeElement).toBe(unread);
  });

  it('updates options in place and stays stable over repeated updates', async () => {
    const onChange = vi.fn();
    const group = (list: readonly { value: string; label: string }[], value: string) => (
      <ToggleGroup label="Filter" options={list} value={value} onChange={onChange} />
    );
    const { rerender, container } = render(group(options, 'all'));
    const all = screen.getByRole('button', { name: 'All' });
    rerender(
      group(
        [
          { value: 'done', label: 'Done' },
          { value: 'all', label: 'Everything' },
        ],
        'all',
      ),
    );
    expect(screen.getByRole('button', { name: 'Everything' })).toBe(all);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Done', 'Everything']);
    await expectStable(container, (i) => rerender(group(options, options[(i + 2) % 2]!.value)));
  });
});

describe('Status', () => {
  it('holds exactly the value and takes its name from the label', async () => {
    const { rerender, container } = render(<Status label="Unread" value={3} />);
    const status = screen.getByRole('status', { name: 'Unread' });
    expect(status.textContent).toBe('3');
    rerender(<Status label="Unread" value={4} hideLabel />);
    expect(screen.getByRole('status', { name: 'Unread' })).toBe(status);
    expect(status.textContent).toBe('4');
    expect(screen.getByText('Unread').hidden).toBe(true);
    await expectStable(container, (i) => rerender(<Status label="Unread" value={i % 5} />));
  });
});

describe('SelectableList', () => {
  const items: SelectableItem[] = [
    { key: 'a', label: 'Alpha', detail: 'First line', marker: 'unread' },
    { key: 'b', label: 'Beta' },
    { key: 'c', label: 'Gamma' },
  ];

  function setup() {
    const onSelect = vi.fn();
    const list = (next: readonly SelectableItem[], currentKey?: string) => (
      // A new onSelect on every render, as an inline handler would be.
      <SelectableList
        label="Conversations"
        items={next}
        currentKey={currentKey}
        onSelect={(key) => onSelect(key)}
      />
    );
    const view = render(list(items, 'b'));
    const update = (next: readonly SelectableItem[], currentKey?: string) =>
      view.rerender(list(next, currentKey));
    return { update, onSelect, root: screen.getByRole('list', { name: 'Conversations' }) };
  }

  it('names each item, marks one current and reports a selection', async () => {
    const { root, onSelect } = setup();
    expect(within(root).getAllByRole('listitem')).toHaveLength(3);
    const alpha = within(root).getByRole('button', { name: 'Alpha unread' });
    expect(alpha.getAttribute('aria-current')).toBeNull();
    expect(within(root).getByRole('button', { current: true }).textContent).toBe('Beta');
    await userEvent.click(alpha);
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('keeps focus on the same item across updates and reorders', () => {
    const { update, root } = setup();
    const gamma = within(root).getByRole('button', { name: 'Gamma' });
    gamma.focus();
    update([items[2]!, items[0]!, items[1]!], 'c');
    expect(document.activeElement).toBe(gamma);
    expect(gamma.getAttribute('aria-current')).toBe('true');
    expect(within(root).getAllByRole('button')[0]).toBe(gamma);
    update([items[1]!, items[2]!]);
    expect(document.activeElement).toBe(gamma);
    expect(within(root).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders only the row whose item changed', () => {
    const counted = items.map((item) => countReads(item, 'label'));
    const stable = counted.map((entry) => entry.value);
    const list = (next: readonly SelectableItem[], currentKey: string) => (
      <SelectableList label="Threads" items={next} currentKey={currentKey} onSelect={() => {}} />
    );
    const { rerender } = render(list(stable, 'b'));
    counted.forEach((entry) => entry.reset());
    const changed = [stable[0]!, { ...items[1]!, label: 'Beta two' }, stable[2]!];
    rerender(list(changed, 'b'));
    expect(screen.getByRole('button', { name: 'Beta two' })).toBeTruthy();
    expect([counted[0]!.reads(), counted[2]!.reads()]).toEqual([0, 0]);
    // Becoming current is a change to that row alone.
    rerender(list(changed, 'c'));
    expect(counted[0]!.reads()).toBe(0);
    expect(counted[2]!.reads()).toBeGreaterThan(0);
  });

  it('touches one row when one item changes, even if every item object is rebuilt', () => {
    const { update, root } = setup();
    const before = within(root).getAllByRole('button');
    const stop = watchMutations(root);
    update(
      items.map((item) => (item.key === 'b' ? { ...item, marker: '2 new' } : { ...item })),
      'b',
    );
    const changed = stop();
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((node) => before[1]!.contains(node))).toBe(true);
    expect(within(root).getByRole('button', { name: 'Beta 2 new' })).toBe(before[1]);
    expect(within(root).getAllByRole('button')).toEqual(before);
  });

  it('adds no nodes or listeners over repeated updates', async () => {
    const { update, root } = setup();
    await expectStable(root, (i) =>
      update(i % 2 === 0 ? items : [items[2]!, items[1]!, items[0]!], items[(i + 3) % 3]!.key),
    );
  });
});

describe('Log', () => {
  const entries: LogEntry[] = [
    { key: 'm1', text: 'Hello', label: 'Ada', data: { kind: 'incoming' } },
    { key: 'm2', text: 'Thinking', label: 'Bot', busy: true, data: { kind: 'outgoing' } },
  ];

  function setup() {
    const handle = createRef<LogHandle>();
    const renders = vi.fn();
    function Screen(props: { entries: readonly LogEntry[]; role?: 'region' | 'log' }) {
      renders();
      return <Log label="Messages" ref={handle} {...props} />;
    }
    const view = render(<Screen entries={entries} />);
    const update = (next: readonly LogEntry[], role?: 'region' | 'log') =>
      view.rerender(role ? <Screen entries={next} role={role} /> : <Screen entries={next} />);
    const article = (name: string) => screen.getByRole('article', { name });
    return { log: () => handle.current!, update, article, renders, root: view.container };
  }

  it('is a labelled region of entries with busy state and data attributes', () => {
    const { update, article } = setup();
    const region = screen.getByRole('region', { name: 'Messages' });
    const bot = within(region).getByRole('article', { name: 'Bot' });
    expect(bot.getAttribute('aria-busy')).toBe('true');
    expect(bot.dataset.kind).toBe('outgoing');
    expect(region.tabIndex).toBe(0);
    update(
      [entries[0]!, { key: 'm2', text: 'Thinking', label: 'Bot', data: { stopReason: 'user' } }],
      'log',
    );
    expect(screen.getByRole('log', { name: 'Messages' })).toBe(region);
    expect(article('Bot')).toBe(bot);
    expect(bot.hasAttribute('aria-busy')).toBe(false);
    expect({ ...bot.dataset }).toEqual({ stopReason: 'user' });
  });

  it('grows an entry by appending to its one text node, without a render', () => {
    const { log, update, article, renders } = setup();
    const entry = article('Bot');
    const text = entry.firstChild;
    renders.mockClear();
    const stop = watchMutations(screen.getByRole('region'));
    expect(log().appendText('m2', ' harder')).toBe(true);
    expect(log().appendText('nope', 'x')).toBe(false);
    expect(stop()).toEqual([text]);
    expect(renders).not.toHaveBeenCalled();
    expect(entry.textContent).toBe('Thinking harder');

    // The finished text arrives through props: same node, and only the missing part is added.
    update([entries[0]!, { ...entries[1]!, text: 'Thinking harder!', busy: false }]);
    expect(article('Bot')).toBe(entry);
    expect(entry.childNodes).toHaveLength(1);
    expect(entry.firstChild).toBe(text);
    expect(entry.textContent).toBe('Thinking harder!');
    update([entries[0]!, { ...entries[1]!, text: 'Rewritten' }]);
    expect(entry.textContent).toBe('Rewritten');
  });

  it('renders only the entry that changed', () => {
    const first = countReads(entries[0]!, 'label');
    const log = (text: string) => (
      <Log label="Messages" entries={[first.value, { ...entries[1]!, text }]} />
    );
    const { rerender } = render(log('Thinking'));
    expect(first.reads()).toBeGreaterThan(0);
    first.reset();
    for (let i = 1; i <= 5; i += 1) rerender(log(`Thinking ${'.'.repeat(i)}`));
    expect(screen.getByRole('article', { name: 'Bot' }).textContent).toBe('Thinking .....');
    expect(first.reads()).toBe(0);
  });

  it('touches one entry when one entry changes, even if every entry object is rebuilt', () => {
    const { update, article } = setup();
    const stop = watchMutations(screen.getByRole('region'));
    update(
      entries.map((entry) =>
        entry.key === 'm2'
          ? { ...entry, text: 'Thinking…' }
          : { ...entry, data: { ...entry.data } },
      ),
    );
    const changed = stop();
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((node) => article('Bot').contains(node))).toBe(true);
  });

  it('stays at the bottom while growing, and still when the reader scrolled up', () => {
    const { log, update } = setup();
    const region = screen.getByRole('region');
    let height = 300;
    fakeScroll(region, 100, () => height);
    act(() => log().scrollToBottom());
    expect(log().isAtBottom()).toBe(true);
    height = 360;
    log().appendText('m2', ' more');
    expect(region.scrollTop).toBe(360);
    height = 400;
    update([...entries, { key: 'm3', text: 'New' }]);
    expect(region.scrollTop).toBe(400);

    region.scrollTop = 50;
    height = 460;
    update([...entries, { key: 'm3', text: 'New' }, { key: 'm4', text: 'Newer' }]);
    height = 520;
    log().appendText('m4', ' text');
    expect(region.scrollTop).toBe(50);
    expect(log().isAtBottom()).toBe(false);
  });

  it('replaces the whole set of entries without leaving nodes or listeners behind', async () => {
    const { log, update, root } = setup();
    const other: LogEntry[] = [{ key: 'x1', text: 'Other conversation' }];
    update(other);
    expect(screen.getByRole('region').textContent).toBe('Other conversation');
    expect(log().appendText('m1', 'x')).toBe(false);
    await expectStable(root, (i) => {
      update(i % 2 === 0 ? other : entries);
      update(entries.map((entry) => ({ ...entry, text: `${entry.text} ${i}` })));
      log().appendText('m2', ` token ${i}`);
      update(entries);
    });
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.getByRole('article', { name: 'Bot' }).textContent).toBe('Thinking');
  });
});

describe('SplitLayout', () => {
  it('lays out landmarks, keeps slot content in place and drops to one pane', async () => {
    const page = (full: boolean) => (
      <SplitLayout
        main={<input aria-label="Draft" />}
        {...(full
          ? { header: 'Inbox', side: <p>List</p>, sideLabel: 'Conversations', footer: 'Ready' }
          : {})}
      />
    );
    const { rerender, container } = render(page(true));
    expect(screen.getByRole('navigation', { name: 'Conversations' }).textContent).toBe('List');
    expect(screen.getByRole('banner').textContent).toBe('Inbox');
    expect(screen.getByRole('contentinfo').textContent).toBe('Ready');
    const field = screen.getByRole('textbox', { name: 'Draft' });
    expect(screen.getByRole('main').contains(field)).toBe(true);
    field.focus();
    await expectStable(container, () => rerender(page(true)));
    rerender(page(false));
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(container.textContent).toBe('');
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(field);
    expect(document.activeElement).toBe(field);
  });
});
