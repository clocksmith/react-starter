import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { isAtBottom, shallowEqual, useFollowBottom } from './hooks.js';

export type LogEntry = {
  readonly key: string;
  readonly text: string;
  /** Accessible name of the entry, such as the author. */
  readonly label?: string | undefined;
  /** Still being produced: sets `aria-busy="true"`. */
  readonly busy?: boolean;
  /** Written as `data-*` attributes for styling, such as `{ kind: 'outgoing' }`. */
  readonly data?: Readonly<Record<string, string | undefined>>;
};

export type LogHandle = {
  /**
   * Grows one entry's text in place without rendering anything. Returns false when there is no
   * such entry. Use it for streamed text; put the full text in `entries` when the stream ends.
   */
  appendText(key: string, text: string): boolean;
  isAtBottom(): boolean;
  scrollToBottom(): void;
};

export type LogProps = {
  readonly label: string;
  readonly entries: readonly LogEntry[];
  /** Default `region`. `log` makes assistive technology announce every addition. */
  readonly role?: 'region' | 'log';
  readonly ref?: Ref<LogHandle>;
};

type TextNodes = Map<string, Text>;
type EntryProps = { readonly entry: LogEntry; readonly nodes: TextNodes };

const sameEntry = (a: EntryProps, b: EntryProps) =>
  a.nodes === b.nodes &&
  (a.entry === b.entry ||
    (a.entry.key === b.entry.key &&
      a.entry.text === b.entry.text &&
      a.entry.label === b.entry.label &&
      a.entry.busy === b.entry.busy &&
      shallowEqual(a.entry.data, b.entry.data)));

const dataAttributes = (data: LogEntry['data'] = {}) =>
  Object.fromEntries(
    Object.entries(data).map(([name, value]) => [
      `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
      value,
    ]),
  );

/**
 * One entry. Its text lives in a single text node that this component writes, not React, and
 * that only grows while text streams in: a reader's selection inside it survives, and
 * `appendText` can add to it without a render.
 */
const LogEntryView = memo(function LogEntryView({ entry, nodes }: EntryProps) {
  const article = useRef<HTMLElement>(null);
  const { key, text } = entry;
  useLayoutEffect(() => {
    const element = article.current;
    if (!element) return;
    const node =
      (element.firstChild as Text | null) ??
      element.appendChild(element.ownerDocument.createTextNode(''));
    if (text.startsWith(node.data)) node.appendData(text.slice(node.length));
    else node.data = text;
    nodes.set(key, node);
    return () => {
      if (nodes.get(key) === node) nodes.delete(key);
    };
  }, [key, text, nodes]);
  return (
    <article
      ref={article}
      className="ui-log-entry"
      aria-label={entry.label}
      aria-busy={entry.busy ? 'true' : undefined}
      {...dataAttributes(entry.data)}
    />
  );
}, sameEntry);

/**
 * A labelled, keyboard-scrollable list of keyed text entries, such as a conversation. It opens at
 * the bottom and stays there while entries arrive or grow, unless the reader scrolled up. Entries
 * are memoised, so one entry changing renders that entry alone. After switching to a different
 * conversation call `scrollToBottom`, or give the log a new `key`.
 */
export function Log({ label, entries, role = 'region', ref }: LogProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [nodes] = useState<TextNodes>(() => new Map());
  const follow = useFollowBottom(scroller, [entries]);
  useImperativeHandle(
    ref,
    () => ({
      appendText(key, text) {
        const node = nodes.get(key);
        if (node && text !== '') {
          node.appendData(text);
          follow();
        }
        return node !== undefined;
      },
      isAtBottom: () => scroller.current !== null && isAtBottom(scroller.current),
      scrollToBottom() {
        const element = scroller.current;
        if (element) element.scrollTop = element.scrollHeight;
        follow();
      },
    }),
    [nodes, follow],
  );
  return (
    <div ref={scroller} className="ui-log" tabIndex={0} role={role} aria-label={label}>
      {entries.map((entry) => (
        <LogEntryView key={entry.key} entry={entry} nodes={nodes} />
      ))}
    </div>
  );
}
