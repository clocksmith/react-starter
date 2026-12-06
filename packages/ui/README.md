# UI controls

Each control is a React component that takes plain props; the caller owns the data. Rows, entries
and cells are memoised, and text fields are written to only when the outside value differs from
what the field holds, so a render never disturbs focus, caret, selection, an input-method
composition or scroll position. Everything works under `StrictMode`. Props types in the source
file are the full reference.

| Control                           | What it renders                                                                                                                                                                                                                                                  | Use it for                                   | Source                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| `TextField`                       | Labelled `input`, `type: 'text' \| 'search'`; `clearOnEscape`; `hideLabel` keeps the accessible name                                                                                                                                                             | Search boxes, single-line fields             | [fields.tsx](src/fields.tsx)                                               |
| `Composer`                        | Labelled `textarea` plus a submit `button` with a real `disabled`; submits on Cmd+Enter (Apple platforms) or Ctrl+Enter; never during IME composition                                                                                                            | Reply boxes, note entry                      | [fields.tsx](src/fields.tsx)                                               |
| `ToggleGroup`                     | `role="group"` named by `label`, one `button` per option, exactly one `aria-pressed="true"`                                                                                                                                                                      | Filters, view switches                       | [choices.tsx](src/choices.tsx)                                             |
| `Status`                          | `role="status"` named by `label`; its text is the value alone                                                                                                                                                                                                    | Counts, totals, save state                   | [choices.tsx](src/choices.tsx)                                             |
| `SelectableList`                  | `role="list"` of `listitem`s, each one `button` named `label` + optional `marker`; the current one has `aria-current="true"`; changing one item renders one row                                                                                                  | Thread lists, navigation lists               | [choices.tsx](src/choices.tsx)                                             |
| `Log`                             | Scrolling `role="region"` (or `log`) of `article` entries named by `entry.label`, `aria-busy` while `entry.busy`, `data-*` from `entry.data`; `ref.current.appendText(key, text)` grows one entry without a render                                               | Conversations, activity feeds, streamed text | [log.tsx](src/log.tsx)                                                     |
| `Grid`                            | `role="grid"` table with `columnheader`s, `row`s (`aria-rowindex`), `gridcell`s (`aria-colindex`), one `aria-selected` active cell, `aria-readonly` columns, in-cell `textbox` editor with `aria-invalid` on a refused commit; changing one cell renders one row | Editable tables and sheets                   | [grid.tsx](src/grid.tsx)                                                   |
| `SplitLayout`                     | Full-height page: optional header, side pane (`nav`), main pane (`main`), footer; no horizontal overflow at 390 px                                                                                                                                               | Page frame                                   | [splitLayout.tsx](src/splitLayout.tsx)                                     |
| `ActionButton`, `SecondaryAction` | `button` with pending state                                                                                                                                                                                                                                      | Actions                                      | [actionButton.tsx](src/actionButton.tsx), [surfaces.tsx](src/surfaces.tsx) |
| `AsyncContent`                    | Loading, empty, error-with-retry around content that stays mounted                                                                                                                                                                                               | Anything loaded                              | [asyncContent.tsx](src/asyncContent.tsx)                                   |
| `NoticeHost`, `useNotice`         | Polite live region for transient notices                                                                                                                                                                                                                         | App-wide messages                            | [notice.tsx](src/notice.tsx)                                               |

Hooks, in [hooks.ts](src/hooks.ts):

| Hook                                        | What it does                                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `useStoreSelector(store, select, isEqual?)` | Reads one slice of a store (`createStore` from `@react-starter/core`). Renders again only when the slice changes. Pass `shallowEqual` when `select` builds an object or array.                   |
| `useOwned(create, dispose)`                 | Owns one object per mount and disposes it on unmount, correctly under `StrictMode`. Returns `null` on the first render. The object may be a function, such as the `stop` from `followAfterLoad`. |
| `useLatest(value)`                          | A ref holding the newest value, for listeners registered once.                                                                                                                                   |
| `useFollowBottom(ref, deps)`                | Keeps a scroller at the bottom for a reader who is there; leaves a scrolled-up reader alone. `Log` already uses it.                                                                              |

Helpers, in [keys.ts](src/keys.ts): `isPrimaryModifier(event)` is Cmd on Apple platforms and Ctrl
elsewhere; `isComposingKey(event)` is true for keys that belong to an IME composition. Both take
React or native events.

## A screen that uses them

The store is plain TypeScript and lives in the feature's application layer. `followAfterLoad`
from `@react-starter/core` fills it: it subscribes to live events, loads the snapshot, then
applies the snapshot and the events that arrived meanwhile, in order.

```tsx
// features/inbox/application/inboxStore.ts
export function createInboxStore(service: InboxService) {
  const store = createStore<InboxState>(emptyInbox);
  const tokens = new Set<(token: Token) => void>();
  const stop = followAfterLoad({
    load: () => service.loadThreads(),
    subscribe: (listener) => service.subscribe(listener),
    onSnapshot: (threads) => store.set((state) => withThreads(state, threads)),
    // Without this a failed load leaves the screen on its empty state, with no message.
    onError: (error) => store.set((state) => ({ ...state, loadFailure: failureKindOf(error) })),
    onEvent: (event) => {
      // Streamed text is an event, not new state: nothing renders for it.
      if (event.kind === 'token') tokens.forEach((listener) => listener(event));
      else store.set((state) => applyEvent(state, event));
    },
  });
  const open = (id: string) => store.set((state) => ({ ...state, openId: id }));
  const onToken = (listener: (token: Token) => void) => {
    tokens.add(listener);
    return () => void tokens.delete(listener);
  };
  return { ...store, open, onToken, dispose: stop };
}

// features/inbox/presentation/InboxScreen.tsx: reads slices, composes controls, renders no markup.
export function InboxScreen({ service }: { service: InboxService }) {
  const store = useOwned(
    () => createInboxStore(service),
    (owned) => owned.dispose(),
  );
  return store ? <Inbox store={store} /> : null;
}

function Inbox({ store }: { store: InboxStore }) {
  // One selector per thing shown. Each renders this component only when its slice changes.
  const unread = useStoreSelector(store, (s) => s.unreadCount);
  const list = useStoreSelector(
    store,
    (s) => ({ items: s.visibleThreads, currentKey: s.openId }),
    shallowEqual,
  );
  const entries = useStoreSelector(store, (s) => s.openMessages);

  const log = useRef<LogHandle>(null);
  useEffect(
    () => store.onToken(({ messageId, text }) => log.current?.appendText(messageId, text)),
    [store],
  );

  return (
    <SplitLayout
      sideLabel="Threads"
      side={
        <>
          <Status label="Unread threads" value={unread} />
          <SelectableList label="Threads" {...list} onSelect={store.open} />
        </>
      }
      main={<Log ref={log} label="Conversation" entries={entries} />}
    />
  );
}
```

Things to know:

- Keep `Grid`'s `columns` the same array between renders (a constant or `useMemo`). `rows`,
  `items` and `entries` may be rebuilt freely: unchanged ones are recognised by content.
- `Grid` shows what `rows` says. Store the text in `onCommit`, or return `false` or a message to
  refuse it. Undo and redo: keep steps in `createHistory` from `@react-starter/core` and bind the
  shortcut in `onKey`.
- For one streaming `Log` entry use either `appendText` or a growing `entry.text`, not both at
  once. When the stream ends, put the full text in `entries`.
- `PageSurface` moves focus to its title when it replaces a page whose pressed control is gone.
  `SplitLayout` does not: when its main pane changes to a different page, focus the new heading or
  first control from the screen.
- Show `loadFailure` from the store with `AsyncContent` (`errorMessage`, `onRetry`); the sketch
  above leaves that out for length.
- To start over with a new store (another account, another document), change the `key` of the
  component that calls `useOwned`.

If a control's roles do not match what the app must render, write the app's own control in the
app and reuse the hooks and helpers above. Do not bend the app to fit a control.
