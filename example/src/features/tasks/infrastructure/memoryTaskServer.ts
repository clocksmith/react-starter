import { AppFailure, type SessionIdentity } from '@react-starter/core';
import { completeTask, type Task } from '../domain/task';
import type { TaskApi } from './taskApi';
import type { StoredResult, TaskPersistence } from './taskPersistence';

export type CompletionBehavior = 'succeed' | 'reject' | 'loseResponse';

const accountKey = (identity: SessionIdentity) =>
  JSON.stringify([identity.accountId, identity.tenantId ?? null]);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Synthetic server state survives account replacement, like a remote service. */
export class MemoryTaskServer {
  readonly latencyMs: number;
  readonly #persistence: TaskPersistence | undefined;
  completionRequests = 0;
  readonly #accounts = new Map<string, Map<string, Task>>();
  readonly #results = new Map<string, StoredResult>();
  readonly #nextCompletion = new Map<string, CompletionBehavior>();

  constructor(options: { latencyMs?: number; persistence?: TaskPersistence } = {}) {
    this.#persistence = options.persistence;
    this.latencyMs = options.latencyMs ?? 300;
  }

  /** Arms one failure for the next completion by this account only. */
  simulateNextCompletion(identity: SessionIdentity, behavior: CompletionBehavior): void {
    this.#nextCompletion.set(accountKey(identity), behavior);
  }

  /** Arrow property so it can be passed around as a factory. */
  readonly forAccount = (identity: SessionIdentity): TaskApi => {
    const account = accountKey(identity);
    const tasks = () => this.#tasks(identity);
    return {
      list: async () => {
        const snapshot = [...tasks().values()];
        await delay(this.latencyMs);
        return snapshot;
      },
      read: async (id) => {
        const task = tasks().get(id);
        await delay(this.latencyMs);
        if (!task) throw new AppFailure('validation');
        return task;
      },
      complete: async (id, { note, etag, operationId }) => {
        this.completionRequests++;
        const resultKey = JSON.stringify([account, operationId]);
        const cached = this.#persistence
          ? this.#persistence.load(account)?.results.find(([key]) => key === resultKey)?.[1]
          : this.#results.get(resultKey);
        if (cached) {
          await delay(this.latencyMs);
          if (cached.id !== id || cached.note !== note || cached.etag !== etag) {
            throw new AppFailure('validation');
          }
          return cached.task;
        }
        const behavior = this.#nextCompletion.get(account) ?? 'succeed';
        this.#nextCompletion.delete(account);
        await delay(this.latencyMs);
        if (behavior === 'reject') throw new AppFailure('validation');
        const persisted = this.#persistence?.load(account);
        const previous =
          persisted?.results.find(([key]) => key === resultKey)?.[1] ??
          this.#results.get(resultKey);
        if (previous) {
          if (previous.id !== id || previous.note !== note || previous.etag !== etag)
            throw new AppFailure('validation');
          return previous.task;
        }
        const records = this.#persistence ? new Map(tasks()) : tasks();
        const task = records.get(id);
        if (!task) throw new AppFailure('validation');
        if (task.versionToken !== etag) throw new AppFailure('conflict');
        if (task.completed || note.trim() === '') throw new AppFailure('validation');
        const result = completeTask(task, note, {
          revision: task.revision + 1,
          versionToken: `"task-${id}-${task.revision + 1}"`,
        });
        const receipt = { id, note, etag, task: result };
        if (this.#persistence) {
          const results = [...(persisted?.results ?? []), [resultKey, receipt] as const];
          records.set(id, result);
          // A single synchronous write stores both the task and its retry receipt.
          this.#persistence.save(account, { tasks: [...records.values()], results });
        } else {
          records.set(id, result);
          this.#results.set(resultKey, receipt);
        }
        // The write happened; only the reply is lost.
        if (behavior === 'loseResponse') throw new AppFailure('unavailable');
        return result;
      },
    };
  };

  #tasks(identity: SessionIdentity): Map<string, Task> {
    const key = accountKey(identity);
    const persisted = this.#persistence?.load(key);
    if (persisted) return new Map(persisted.tasks.map((task) => [task.id, task]));
    let tasks = this.#accounts.get(key);
    if (!tasks) {
      const seed = (id: string, title: string, revision: number): Task => ({
        id,
        title: `${identity.accountId}: ${title}`,
        revision,
        versionToken: `"task-${id}-${revision}"`,
        completed: false,
        note: '',
      });
      tasks = new Map([
        ['1', seed('1', 'Plan the first release', 7)],
        ['2', seed('2', 'Review the checklist', 1)],
      ]);
      this.#accounts.set(key, tasks);
    }
    return tasks;
  }
}
