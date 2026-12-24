import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';

/** True when both values are the same, or are objects or arrays whose entries are the same. */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return keys.every((key) => Object.hasOwn(right, key) && Object.is(left[key], right[key]));
}

/** What `useStoreSelector` reads. `createStore` from the core package fits. */
export type ReadableStore<T> = {
  get(): T;
  subscribe(listener: () => void): () => void;
};

/**
 * Reads one slice of a store. The component renders again only when the slice changes, as judged
 * by `isEqual` (default `Object.is`). Pass `shallowEqual` when `select` builds a new object or
 * array each time. `select` may be an inline function.
 */
export function useStoreSelector<T, S>(
  store: ReadableStore<T>,
  select: (state: T) => S,
  isEqual: (a: S, b: S) => boolean = Object.is,
): S {
  // The last answer, so that an unchanged slice keeps its identity between calls and renders.
  const cache = useRef<{ state: T; select: (state: T) => S; selected: S } | null>(null);
  const getSnapshot = () => {
    const state = store.get();
    const last = cache.current;
    if (last && Object.is(last.state, state) && last.select === select) return last.selected;
    const next = select(state);
    const selected = last && isEqual(last.selected, next) ? last.selected : next;
    cache.current = { state, select, selected };
    return selected;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/**
 * A ref that always holds the latest value, for callbacks registered once (document listeners,
 * timers, store subscriptions) that must call the newest handler. Read it in handlers and
 * effects, not during render.
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Owns one object per mount: `create` runs when the component mounts and `dispose` receives that
 * same object when it unmounts. Use it for a screen's store or controller.
 *
 * Returns `null` on the first render, because the object is created in an effect. That is what
 * makes it correct under StrictMode, where React mounts, unmounts and mounts again: the first
 * object is disposed and the second is the one returned. Render a loading state, or nothing, for
 * `null`. For a new object when an input changes, change the `key` of the owning component.
 * The owned value may be a function, such as the `stop` that `followAfterLoad` returns.
 */
export function useOwned<T>(create: () => T, dispose: (owned: T) => void): T | null {
  const [owned, setOwned] = useState<T | null>(null);
  const latest = useLatest({ create, dispose });
  useEffect(() => {
    const { create: acquire, dispose: release } = latest.current;
    const value = acquire();
    // In an updater, because React would call a function passed directly as if it were one: an
    // owned `stop` or `unsubscribe` would run at once and never be returned.
    setOwned(() => value);
    return () => {
      release(value);
    };
  }, [latest]);
  return owned;
}

const BOTTOM_SLACK_PX = 4;

/** True when `scroller` shows its last line. */
export function isAtBottom(scroller: Element): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;
}

/**
 * Keeps a scrolling element at the bottom while its content grows, for a reader who is at the
 * bottom, and leaves it alone for a reader who scrolled up. It starts at the bottom.
 *
 * It checks after every render in which `deps` changed, and when the element itself is resized.
 * Returns a function to call after changing the content outside a render (for example appending
 * to a text node), which makes the same check.
 */
export function useFollowBottom(
  ref: RefObject<Element | null>,
  deps?: readonly unknown[],
): () => void {
  // The sizes at the last check. Content that grew since then has not moved `scrollTop`, so these
  // tell whether the reader was at the bottom before it grew.
  const seen = useRef<{ scrollHeight: number; clientHeight: number } | null>(null);
  const follow = useCallback(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const last = seen.current;
    const { scrollHeight, clientHeight } = scroller;
    const wasAtBottom =
      !last || last.scrollHeight - scroller.scrollTop - last.clientHeight <= BOTTOM_SLACK_PX;
    const resized = last?.scrollHeight !== scrollHeight || last.clientHeight !== clientHeight;
    // The browser clamps this to the last line.
    if (wasAtBottom && resized) scroller.scrollTop = scrollHeight;
    seen.current = { scrollHeight, clientHeight };
  }, [ref]);

  // The caller's `deps` say when the content changed; without them this runs after every render.
  useLayoutEffect(follow, deps);

  useEffect(() => {
    const scroller = ref.current;
    const Observer = scroller?.ownerDocument.defaultView?.ResizeObserver;
    if (!scroller || !Observer) return;
    const observer = new Observer(follow);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, [ref, follow]);
  return follow;
}
