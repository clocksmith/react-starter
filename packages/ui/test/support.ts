import { expect, vi } from 'vitest';

export function setPlatform(platform: string): void {
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
}

/** Counts every node under `root`, to prove repeated updates build nothing new. */
export const nodeCount = (root: Node): number =>
  1 + Array.from(root.childNodes).reduce((sum, child) => sum + nodeCount(child), 0);

/**
 * Runs `cycle` 50 times and asserts that no node was added under `root` and no listener was
 * added to `root` or anything inside it.
 */
export async function expectStable(
  root: Node,
  cycle: (i: number) => void | Promise<void>,
): Promise<void> {
  await cycle(-1);
  const nodes = nodeCount(root);
  const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
  for (let i = 0; i < 50; i += 1) await cycle(i);
  const inside = listen.mock.contexts.filter(
    (target) => target instanceof Node && root.contains(target),
  );
  listen.mockRestore();
  expect(nodeCount(root)).toBe(nodes);
  expect(inside).toEqual([]);
}

/** jsdom has no layout, so the test supplies the scroll geometry. */
export function fakeScroll(element: Element, clientHeight: number, height: () => number): void {
  Object.defineProperty(element, 'clientHeight', { get: () => clientHeight, configurable: true });
  Object.defineProperty(element, 'scrollHeight', { get: height, configurable: true });
}

/** Records every DOM change under `root` until `stop` returns the nodes that changed. */
export function watchMutations(root: Node): () => Node[] {
  const observer = new MutationObserver(() => {});
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  return () => {
    const targets = observer.takeRecords().map((record) => record.target);
    observer.disconnect();
    return targets;
  };
}

/**
 * Wraps `target` so that `reads()` counts how often `property` was read. A memoised row compares
 * an unchanged object by reference and so never reads it; rendering the row does.
 */
export function countReads<T extends object>(target: T, property: keyof T) {
  let reads = 0;
  const value = new Proxy(target, {
    get(inner, name, receiver) {
      if (name === property) reads += 1;
      return Reflect.get(inner, name, receiver) as unknown;
    },
  });
  return {
    value,
    reads: () => reads,
    reset: () => {
      reads = 0;
    },
  };
}
