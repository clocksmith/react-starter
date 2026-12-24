// @vitest-environment jsdom
import { act, cleanup, configure, render, screen } from '@testing-library/react';
import { StrictMode, useEffect, useRef, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../core/src/index.js';
import {
  shallowEqual,
  useFollowBottom,
  useLatest,
  useOwned,
  useStoreSelector,
} from '../src/index.js';
import { fakeScroll } from './support.js';

beforeAll(() => {
  configure({ reactStrictMode: true });
});
afterEach(cleanup);

describe('shallowEqual', () => {
  it('compares one level of objects and arrays', () => {
    const item = { id: 1 };
    expect(shallowEqual({ a: 1, item }, { a: 1, item })).toBe(true);
    expect(shallowEqual([item, 2], [item, 2])).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(shallowEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(shallowEqual({ item: { id: 1 } }, { item: { id: 1 } })).toBe(false);
    expect(shallowEqual([], {})).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);
    expect(shallowEqual(Number.NaN, Number.NaN)).toBe(true);
  });
});

describe('useStoreSelector', () => {
  type State = { readonly count: number; readonly name: string; readonly tags: readonly string[] };
  const start: State = { count: 1, name: 'Ada', tags: ['a'] };

  it('renders again only when its slice changes', () => {
    const store = createStore(start);
    const renders = vi.fn();
    function Count() {
      const count = useStoreSelector(store, (state) => state.count);
      renders();
      return <p>count {count}</p>;
    }
    render(<Count />);
    renders.mockClear();
    act(() => store.set((state) => ({ ...state, name: 'Grace' })));
    expect(renders).not.toHaveBeenCalled();
    act(() => store.set((state) => ({ ...state, count: 2 })));
    expect(screen.getByText('count 2')).toBeTruthy();
  });

  it('keeps one object for a slice that is rebuilt but shallow-equal, without looping', () => {
    const store = createStore(start);
    const seen: object[] = [];
    function Summary() {
      // A new object on every call, from a new function on every render.
      const slice = useStoreSelector(
        store,
        (state) => ({ name: state.name, tags: state.tags }),
        shallowEqual,
      );
      seen.push(slice);
      return <p>{slice.name}</p>;
    }
    const { rerender } = render(<Summary />);
    act(() => store.set((state) => ({ ...state, count: 5 })));
    rerender(<Summary />);
    expect(new Set(seen).size).toBe(1);
    const before = seen.length;
    act(() => store.set((state) => ({ ...state, name: 'Grace' })));
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(new Set(seen).size).toBe(2);
    // One update is one render (two under StrictMode), not a loop.
    expect(seen.length - before).toBeLessThanOrEqual(2);
  });

  it('does not loop when a rebuilt slice is compared with the default Object.is', () => {
    const store = createStore(start);
    const renders = vi.fn();
    function Tags() {
      const slice = useStoreSelector(store, (state) => ({ tags: state.tags }));
      renders();
      return <p>{slice.tags.join(',')}</p>;
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<Tags />);
    act(() => store.set((state) => ({ ...state, tags: ['a', 'b'] })));
    expect(screen.getByText('a,b')).toBeTruthy();
    expect(renders.mock.calls.length).toBeLessThanOrEqual(4);
    expect(errors).not.toHaveBeenCalled();
  });

  it('follows a different store or selector and unsubscribes on unmount', () => {
    const listeners = new Set<() => void>();
    const base = createStore(start);
    const counted = {
      get: base.get,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        const stop = base.subscribe(listener);
        return () => {
          listeners.delete(listener);
          stop();
        };
      },
    };
    function Field({ field }: { field: 'count' | 'name' }) {
      return <p>{useStoreSelector(counted, (state) => String(state[field]))}</p>;
    }
    const { rerender, unmount } = render(<Field field="count" />);
    rerender(<Field field="name" />);
    expect(screen.getByText('Ada')).toBeTruthy();
    for (let i = 0; i < 50; i += 1) act(() => base.set((state) => ({ ...state, count: i })));
    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });
});

describe('useOwned', () => {
  it('releases an acquired object with the disposer that acquired it', () => {
    const first = vi.fn(),
      second = vi.fn();
    const value = {};
    function Owner({ dispose }: { dispose: (value: object) => void }) {
      useOwned(() => value, dispose);
      return null;
    }
    const { rerender, unmount } = render(<Owner dispose={first} />);
    first.mockClear();
    rerender(<Owner dispose={second} />);
    unmount();
    expect(first).toHaveBeenCalledExactlyOnceWith(value);
    expect(second).not.toHaveBeenCalled();
  });

  function setup(wrapper?: (props: { children: ReactNode }) => ReactNode) {
    let made = 0;
    const create = vi.fn(() => ({ id: (made += 1) }));
    const dispose = vi.fn();
    const seen: ({ id: number } | null)[] = [];
    function Owner() {
      const owned = useOwned(create, dispose);
      seen.push(owned);
      return <p>{owned ? `owned ${owned.id}` : 'none'}</p>;
    }
    configure({ reactStrictMode: false });
    const view = render(<Owner />, wrapper ? { wrapper } : {});
    configure({ reactStrictMode: true });
    return { create, dispose, seen, view };
  }

  it('creates one object per mount and disposes it on unmount', () => {
    const { create, dispose, seen, view } = setup();
    expect(seen[0]).toBeNull();
    expect(screen.getByText('owned 1')).toBeTruthy();
    view.rerender(<p>gone</p>);
    expect(create).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledWith({ id: 1 });
  });

  it('disposes the object from the mount that StrictMode throws away', () => {
    const { create, dispose, view } = setup(StrictMode);
    expect(create).toHaveBeenCalledTimes(2);
    expect(dispose.mock.calls).toEqual([[{ id: 1 }]]);
    expect(screen.getByText('owned 2')).toBeTruthy();
    view.unmount();
    expect(dispose.mock.calls).toEqual([[{ id: 1 }], [{ id: 2 }]]);
  });
});

describe('useOwned with a function', () => {
  it('owns a stop function without calling it before unmount', () => {
    // `followAfterLoad` and most `subscribe` calls return the function that stops them.
    const stop = vi.fn();
    const seen: unknown[] = [];
    function Owner() {
      const owned = useOwned(
        () => stop,
        (owned) => owned(),
      );
      seen.push(owned);
      return <p>{owned ? 'following' : 'none'}</p>;
    }
    configure({ reactStrictMode: false });
    const view = render(<Owner />);
    configure({ reactStrictMode: true });
    expect(screen.getByText('following')).toBeTruthy();
    expect(seen.at(-1)).toBe(stop);
    expect(stop).not.toHaveBeenCalled();
    view.unmount();
    expect(stop.mock.calls).toEqual([[]]);
  });
});

describe('useLatest', () => {
  it('lets a listener registered once call the newest handler', () => {
    const add = vi.spyOn(document, 'addEventListener');
    function Shortcut({ onKey }: { onKey: (key: string) => void }) {
      const latest = useLatest(onKey);
      const node = useRef<HTMLParagraphElement>(null);
      useEffect(() => {
        const page = node.current!.ownerDocument;
        const listener = (event: KeyboardEvent) => latest.current(event.key);
        page.addEventListener('keydown', listener);
        return () => page.removeEventListener('keydown', listener);
      }, [latest]);
      return <p ref={node}>shortcut</p>;
    }
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Shortcut onKey={first} />);
    const registered = add.mock.calls.filter(([type]) => type === 'keydown').length;
    rerender(<Shortcut onKey={second} />);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('k');
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(registered);
  });
});

describe('useFollowBottom', () => {
  let follow: () => void = () => {};
  function Feed({ lines }: { lines: number }) {
    const scroller = useRef<HTMLDivElement>(null);
    follow = useFollowBottom(scroller, [lines]);
    return <div ref={scroller} data-testid="feed" />;
  }

  it('follows the bottom for a reader who is there and leaves a scrolled-up reader alone', () => {
    let height = 300;
    const { rerender } = render(<Feed lines={1} />);
    const feed = screen.getByTestId('feed');
    fakeScroll(feed, 100, () => height);
    rerender(<Feed lines={2} />);
    expect(feed.scrollTop).toBe(300);
    height = 400;
    rerender(<Feed lines={3} />);
    expect(feed.scrollTop).toBe(400);

    feed.scrollTop = 120;
    height = 500;
    rerender(<Feed lines={4} />);
    height = 600;
    rerender(<Feed lines={5} />);
    expect(feed.scrollTop).toBe(120);

    // Back at the bottom by hand: following resumes.
    feed.scrollTop = 500;
    height = 700;
    rerender(<Feed lines={6} />);
    expect(feed.scrollTop).toBe(700);
  });

  it('makes the same check on request, for content changed outside a render', () => {
    let height = 300;
    render(<Feed lines={1} />);
    const feed = screen.getByTestId('feed');
    fakeScroll(feed, 100, () => height);
    follow();
    height = 350;
    follow();
    expect(feed.scrollTop).toBe(350);
    feed.scrollTop = 0;
    height = 450;
    follow();
    expect(feed.scrollTop).toBe(0);
  });
});
