import { AppFailure } from '@react-starter/core';
import type { Task } from '../domain/task';
export type StoredResult = { id: string; note: string; etag: string; task: Task };

export type TaskSnapshot = {
  readonly tasks: readonly Task[];
  readonly results: readonly (readonly [string, StoredResult])[];
};

/** Local persistence plugin; a single account-scoped snapshot includes retry receipts. */
export interface TaskPersistence {
  load(accountKey: string): TaskSnapshot | null;
  save(accountKey: string, snapshot: TaskSnapshot): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isTask(value: unknown): value is Task {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    typeof value.versionToken === 'string' &&
    typeof value.completed === 'boolean' &&
    typeof value.note === 'string'
  );
}

function isReceipt(value: unknown): value is StoredResult {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.note === 'string' &&
    typeof value.etag === 'string' &&
    isTask(value.task) &&
    value.task.id === value.id
  );
}

function isSnapshot(value: unknown): value is TaskSnapshot {
  return (
    isRecord(value) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isTask) &&
    Array.isArray(value.results) &&
    value.results.every(
      (entry: unknown) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isReceipt(entry[1]),
    )
  );
}

/** Demo data only. Never store tokens, credentials or sensitive production records here.
 * One tab owns local mutations; use a service or transactional database for concurrent writers.
 */
export function createBrowserTaskPersistence(
  storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage,
  namespace = 'react-starter/demo-tasks/v1',
): TaskPersistence {
  const key = (account: string) => `${namespace}:${encodeURIComponent(account)}`;
  return {
    load(account) {
      try {
        const raw = storage().getItem(key(account));
        if (raw === null) return null;
        const snapshot: unknown = JSON.parse(raw);
        if (!isSnapshot(snapshot)) throw new Error('Invalid saved demo snapshot');
        return snapshot;
      } catch (cause) {
        throw new AppFailure('unavailable', { cause });
      }
    },
    save(account, snapshot) {
      try {
        storage().setItem(key(account), JSON.stringify(snapshot));
      } catch (cause) {
        throw new AppFailure('unavailable', { cause });
      }
    },
  };
}
