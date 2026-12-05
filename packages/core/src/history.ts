/**
 * Undo and redo for committed steps. A step is whatever the app needs to reverse and reapply one
 * user action: a single cell edit, or a group of edits that must undo together. The history only
 * keeps order; applying a step is the caller's job, so saving, selection and focus stay in one
 * place in the app.
 */
export type History<T> = {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Records a step the user just made. Clears anything that could have been redone. */
  record(step: T): void;
  /** Returns the step to reverse, or `undefined` when there is nothing to undo. */
  undo(): T | undefined;
  /** Returns the step to apply again, or `undefined` when there is nothing to redo. */
  redo(): T | undefined;
  clear(): void;
};

export function createHistory<T>({ limit = 500 }: { readonly limit?: number } = {}): History<T> {
  const done: T[] = [];
  const undone: T[] = [];
  return {
    get canUndo() {
      return done.length > 0;
    },
    get canRedo() {
      return undone.length > 0;
    },
    record(step) {
      done.push(step);
      if (done.length > limit) done.shift();
      undone.length = 0;
    },
    undo() {
      const step = done.pop();
      if (step !== undefined) undone.push(step);
      return step;
    },
    redo() {
      const step = undone.pop();
      if (step !== undefined) done.push(step);
      return step;
    },
    clear() {
      done.length = 0;
      undone.length = 0;
    },
  };
}
