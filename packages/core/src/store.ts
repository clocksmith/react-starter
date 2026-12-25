/**
 * A value with listeners. It is the one place a screen's state lives outside React: services
 * write to it, components read slices of it (`useStoreSelector` in the ui package). Replace the
 * value, never mutate it, so a listener can tell what changed by comparing references.
 */
export type Store<T> = {
  get(): T;
  /** Stores `next`, or the result of `next(current)`. Setting the same value notifies nobody. */
  set(next: T | ((current: T) => T)): void;
  /** Calls `listener` after every change. Returns the function that removes it. */
  subscribe(listener: () => void): () => void;
};

/** Creates a store. A `T` that is itself a function must be set through an updater. */
export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === 'function' ? (next as (current: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      // A copy, so a listener may subscribe or unsubscribe while being notified. Every listener
      // is told even when one throws; the first error is rethrown once all have run.
      let failed = false;
      let firstError: unknown;
      for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try {
          listener();
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
        }
      }
      if (failed) throw firstError;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The part of `AbortSignal` this module needs, so it compiles without browser types. */
export type StopSignal = {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
};

export type FollowAfterLoadOptions<Snapshot, Event> = {
  /** Fetches the starting state. Called once, after `subscribe`. */
  readonly load: () => Promise<Snapshot>;
  /** Starts the live events. Returns the function that stops them. */
  readonly subscribe: (listener: (event: Event) => void) => () => void;
  readonly onSnapshot: (snapshot: Snapshot) => void;
  readonly onEvent: (event: Event) => void;
  /**
   * Called when `load` rejects or throws, or when applying the snapshot or a held event throws.
   * Following has already stopped by then.
   */
  readonly onError?: (error: unknown) => void;
  /** Aborting it is the same as calling the returned `stop`. */
  readonly signal?: StopSignal;
};

/**
 * Loads a snapshot and follows live events without losing or reordering any. It subscribes
 * first and holds the events that arrive while the snapshot loads; then it applies the snapshot,
 * then the held events in order, then each later event as it arrives.
 *
 * Returns `stop`. After `stop` no callback runs again, including for a load still in flight, so
 * starting a second follow after stopping the first can never show the first one's late result.
 *
 * If applying the snapshot or a held event throws, following stops and `onError` gets the error;
 * without an `onError` it is left unhandled so that it is still reported.
 */
export function followAfterLoad<Snapshot, Event>(
  options: FollowAfterLoadOptions<Snapshot, Event>,
): () => void {
  const { load, subscribe, onSnapshot, onEvent, onError, signal } = options;
  let stopped = false;
  let held: Event[] | null = [];
  let unsubscribe: (() => void) | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    held = null;
    signal?.removeEventListener('abort', stop);
    unsubscribe?.();
  };
  if (signal?.aborted) return stop;
  signal?.addEventListener('abort', stop, { once: true });

  unsubscribe = subscribe((event) => {
    if (stopped) return;
    if (held) held.push(event);
    else onEvent(event);
  });
  // `subscribe` may have reported an abort synchronously.
  if (stopped) {
    unsubscribe();
    return stop;
  }

  // A `load` that throws before returning a promise is reported like a rejection, so the
  // subscription above is released instead of leaking.
  let loading: Promise<Snapshot>;
  try {
    loading = load();
  } catch (error) {
    loading = Promise.reject(error);
  }
  loading.then(
    (snapshot) => {
      if (stopped) return;
      try {
        onSnapshot(snapshot);
        // By index: an event raised while replaying joins the end of the queue and keeps its place.
        const queue = held ?? [];
        for (let i = 0; i < queue.length && !stopped; i += 1) onEvent(queue[i] as Event);
        held = null;
      } catch (error) {
        stop();
        if (!onError) throw error;
        onError(error);
      }
    },
    (error: unknown) => {
      if (stopped) return;
      stop();
      onError?.(error);
    },
  );
  return stop;
}
