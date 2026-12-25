import { describe, expect, it, vi } from 'vitest';
import { createStore, followAfterLoad } from '../src/index.js';

describe('createStore', () => {
  it('holds a value, accepts a value or an updater and notifies on change only', () => {
    const store = createStore({ count: 0 });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.set({ count: 1 });
    store.set((current) => ({ count: current.count + 1 }));
    expect(store.get()).toEqual({ count: 2 });
    expect(listener).toHaveBeenCalledTimes(2);
    store.set((current) => current);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.set({ count: 9 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('lets a listener unsubscribe itself or another while being notified', () => {
    const store = createStore(0);
    const calls: string[] = [];
    const stopFirst = store.subscribe(() => {
      calls.push('first');
      stopFirst();
    });
    store.subscribe(() => calls.push('second'));
    store.set(1);
    store.set(2);
    expect(calls).toEqual(['first', 'second', 'second']);
  });

  it('does not call a listener removed by an earlier one in the same notification', () => {
    const store = createStore(0);
    const removed = vi.fn();
    let stop: () => void = () => {};
    store.subscribe(() => stop());
    stop = store.subscribe(removed);
    store.set(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('tells every listener when one throws, then rethrows the first error', () => {
    const store = createStore(0);
    const calls: string[] = [];
    store.subscribe(() => calls.push('first'));
    store.subscribe(() => {
      calls.push('second');
      throw new Error('second boom');
    });
    store.subscribe(() => {
      calls.push('third');
      throw new Error('third boom');
    });
    store.subscribe(() => calls.push('fourth'));
    expect(() => store.set(1)).toThrow('second boom');
    expect(store.get()).toBe(1);
    expect(calls).toEqual(['first', 'second', 'third', 'fourth']);
  });
});

/** A promise the test settles by hand, and an event source that counts its listeners. */
function harness() {
  let resolve!: (snapshot: string[]) => void;
  let reject!: (error: unknown) => void;
  const loaded = new Promise<string[]>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const listeners = new Set<(event: string) => void>();
  const seen: string[] = [];
  const options = {
    load: vi.fn(() => loaded),
    subscribe: (listener: (event: string) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onSnapshot: (snapshot: string[]) => void seen.push(`snapshot:${snapshot.join(',')}`),
    onEvent: (event: string) => void seen.push(event),
  };
  const emit = (event: string) => [...listeners].forEach((listener) => listener(event));
  return { options, resolve, reject, emit, seen, listeners, settled: () => loaded.catch(() => {}) };
}

describe('followAfterLoad', () => {
  it('subscribes before loading and replays early events after the snapshot, in order', async () => {
    const h = harness();
    h.options.load.mockImplementation(() => {
      expect(h.listeners.size).toBe(1);
      return h.settled().then(() => ['a']);
    });
    followAfterLoad(h.options);
    h.emit('e1');
    h.emit('e2');
    expect(h.seen).toEqual([]);
    h.resolve([]);
    await h.settled();
    await Promise.resolve();
    expect(h.seen).toEqual(['snapshot:a', 'e1', 'e2']);
    h.emit('e3');
    expect(h.seen).toEqual(['snapshot:a', 'e1', 'e2', 'e3']);
  });

  it('keeps an event raised during the replay behind the ones already waiting', async () => {
    const h = harness();
    const onEvent = (event: string) => {
      h.seen.push(event);
      if (event === 'e1') h.emit('late');
    };
    followAfterLoad({ ...h.options, onEvent });
    h.emit('e1');
    h.emit('e2');
    h.resolve(['a']);
    await h.settled();
    expect(h.seen).toEqual(['snapshot:a', 'e1', 'e2', 'late']);
  });

  it('applies nothing when stopped before the snapshot arrives', async () => {
    const h = harness();
    const stop = followAfterLoad(h.options);
    h.emit('e1');
    stop();
    expect(h.listeners.size).toBe(0);
    h.resolve(['a']);
    await h.settled();
    h.emit('e2');
    expect(h.seen).toEqual([]);
  });

  it('stops the replay when a callback stops the follow', async () => {
    const h = harness();
    const stop = followAfterLoad({
      ...h.options,
      onEvent: (event) => {
        h.seen.push(event);
        stop();
      },
    });
    h.emit('e1');
    h.emit('e2');
    h.resolve(['a']);
    await h.settled();
    expect(h.seen).toEqual(['snapshot:a', 'e1']);
  });

  it('shows only the second load when the first resolves late', async () => {
    const first = harness();
    const second = harness();
    const shown: string[] = [];
    const follow = (h: ReturnType<typeof harness>) =>
      followAfterLoad({ ...h.options, onSnapshot: (snapshot) => void shown.push(...snapshot) });
    const stopFirst = follow(first);
    stopFirst();
    follow(second);
    second.resolve(['second']);
    first.resolve(['first']);
    await first.settled();
    expect(shown).toEqual(['second']);
  });

  it('reports a failed load once, unsubscribes, and stays quiet if already stopped', async () => {
    const h = harness();
    const onError = vi.fn();
    followAfterLoad({ ...h.options, onError });
    h.reject(new Error('offline'));
    await h.settled();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(h.listeners.size).toBe(0);

    const stopped = harness();
    followAfterLoad({ ...stopped.options, onError })();
    stopped.reject(new Error('offline'));
    await stopped.settled();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes and reports the error when load throws instead of returning a promise', async () => {
    const h = harness();
    const onError = vi.fn();
    const failure = new Error('no client');
    const stop = followAfterLoad({
      ...h.options,
      onError,
      load: () => {
        throw failure;
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(h.listeners.size).toBe(0);
    expect(stop).toBeTypeOf('function');
  });

  it('releases its abort listener when stopped, so a long-lived signal does not collect them', () => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    followAfterLoad({ ...harness().options, signal })();
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1]);
  });

  it('stops following when the snapshot cannot be applied, and reports that error', async () => {
    const h = harness();
    const onError = vi.fn();
    const failure = new Error('snapshot boom');
    followAfterLoad({
      ...h.options,
      onSnapshot: () => {
        throw failure;
      },
      onError,
    });
    h.emit('held');
    h.resolve(['a']);
    await h.settled();
    await Promise.resolve();
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(h.seen).toEqual([]);
    expect(h.listeners.size).toBe(0);
  });

  it('leaves that error unhandled, and so reported, when there is no onError', async () => {
    const h = harness();
    const runner = process.listeners('unhandledRejection');
    const reported: string[] = [];
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', (error) => reported.push((error as Error).message));
    try {
      followAfterLoad({
        ...h.options,
        onSnapshot: () => {
          throw new Error('snapshot boom');
        },
      });
      h.resolve(['a']);
      await h.settled();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of runner) process.on('unhandledRejection', listener);
    }
    expect(reported).toEqual(['snapshot boom']);
  });

  it('stops on an abort signal, and does not start when already aborted', async () => {
    const h = harness();
    const controller = new AbortController();
    followAfterLoad({ ...h.options, signal: controller.signal });
    controller.abort();
    h.resolve(['a']);
    await h.settled();
    expect(h.seen).toEqual([]);
    expect(h.listeners.size).toBe(0);

    const never = harness();
    followAfterLoad({ ...never.options, signal: controller.signal });
    expect(never.options.load).not.toHaveBeenCalled();
    expect(never.listeners.size).toBe(0);
  });
});
