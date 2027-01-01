import { AppFailure, SessionCoordinator } from '@react-starter/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Task, TaskListResource, TaskResource } from '../src/features/tasks/domain/task';
import { MemoryTaskServer } from '../src/features/tasks/infrastructure/memoryTaskServer';
import { SessionTaskRepository } from '../src/features/tasks/infrastructure/sessionTaskRepository';
import type { TaskApi } from '../src/features/tasks/infrastructure/taskApi';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const task = (overrides: Partial<Task> = {}): Task => ({
  id: '1',
  title: 'Task',
  revision: 7,
  versionToken: 'opaque-token-from-server',
  completed: false,
  note: '',
  ...overrides,
});

/** Runs `body` with unhandled rejections collected here instead of failing the test runner. */
async function collectUnhandled(body: () => Promise<void>): Promise<string[]> {
  const runner = process.listeners('unhandledRejection');
  const messages: string[] = [];
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', (error) => messages.push((error as Error).message));
  try {
    await body();
    await tick();
    return messages;
  } finally {
    process.removeAllListeners('unhandledRejection');
    for (const listener of runner) process.on('unhandledRejection', listener);
  }
}

/** An API whose list and write responses the test releases by hand. */
class ControlledApi implements TaskApi {
  readonly listResponse = deferred<Task[]>();
  readonly writeResponse = deferred<Task>();
  writes = 0;
  etags: string[] = [];
  list = () => this.listResponse.promise;
  read = async (id: string) => task({ id });
  complete = (_id: string, request: { note: string; etag: string; operationId: string }) => {
    this.writes++;
    this.etags.push(request.etag);
    return this.writeResponse.promise;
  };
}

describe('SessionTaskRepository', () => {
  let coordinator: SessionCoordinator;
  let operation = 0;
  const A = { accountId: 'A' };

  beforeEach(async () => {
    coordinator = new SessionCoordinator();
    await coordinator.activate(A);
  });
  afterEach(() => coordinator.dispose());

  const repository = (api: TaskApi) =>
    new SessionTaskRepository({
      session: coordinator.state.session!,
      api,
      newOperationId: () => `operation-${operation++}`,
    });

  it('does not let a late list regress a write, and duplicate taps share one operation', async () => {
    const api = new ControlledApi();
    const repo = repository(api);
    await repo.refresh('1');
    const refresh = repo.refreshList();
    const first = repo.complete('1', 'Original note');
    const second = repo.complete('1', 'A duplicate note');
    expect(second).toBe(first);
    expect(api.writes).toBe(1);
    // The server's precondition token is sent back unchanged.
    expect(api.etags).toEqual(['opaque-token-from-server']);
    api.writeResponse.resolve(
      task({ revision: 8, versionToken: 'new-token', completed: true, note: 'Original note' }),
    );
    await first;
    // The list response was requested before the write and arrives after it.
    api.listResponse.resolve([task()]);
    await refresh;
    const detail = repo.snapshot('1');
    expect(detail.task!.revision).toBe(8);
    expect(detail.task!.completed).toBe(true);
    expect(detail.task!.note).toBe('Original note');
  });

  it('shares optimistic state between list and detail and rolls back a rejection', async () => {
    const server = new MemoryTaskServer({ latencyMs: 5 });
    const repo = repository(server.forAccount(A));
    await repo.refreshList();
    const lists: TaskListResource[] = [];
    const details: TaskResource[] = [];
    const stopList = repo.watchList(() => lists.push(repo.listSnapshot()));
    const stopDetail = repo.watch('1', () => details.push(repo.snapshot('1')));
    server.simulateNextCompletion(A, 'reject');
    await expect(repo.complete('1', 'Draft')).rejects.toBeInstanceOf(AppFailure);
    await tick();
    expect(lists.some((list) => list.tasks[0]!.pending && list.tasks[0]!.task!.completed)).toBe(
      true,
    );
    expect(details.some((detail) => detail.pending && detail.task!.completed)).toBe(true);
    expect(details.at(-1)!.task!.completed).toBe(false);
    expect(lists.at(-1)!.tasks[0]!.task!.completed).toBe(false);
    expect(details.at(-1)!.needsRetry).toBe(false);
    expect(details.at(-1)!.failure).toBe('validation');
    stopList();
    stopDetail();
  });

  it('retries a lost response with the original key, payload and precondition', async () => {
    const server = new MemoryTaskServer({ latencyMs: 0 });
    const repo = repository(server.forAccount(A));
    await repo.refresh('1');
    server.simulateNextCompletion(A, 'loseResponse');
    await expect(repo.complete('1', 'Original')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(repo.snapshot('1').needsRetry).toBe(true);
    // A different note cannot be sent while the first outcome is unknown.
    await expect(repo.complete('1', 'Changed')).rejects.toMatchObject({ kind: 'conflict' });
    await repo.retryCompletion('1');
    const settled = repo.snapshot('1');
    expect(settled.task!.note).toBe('Original');
    expect(settled.task!.revision).toBe(8);
    expect(settled.needsRetry).toBe(false);
    expect(server.completionRequests).toBe(2);
  });

  it('rejects invalid custom transport success and does not merge a false completion during retry', async () => {
    const original = task();
    const wrong = task({ revision: 9, completed: true, note: 'Original' }); // token unchanged
    const valid = task({ revision: 8, versionToken: 'v8', completed: true, note: 'Original' });
    let reading = original;
    const attempts: { note: string; etag: string; operationId: string; revision?: number }[] = [];
    const repo = repository({
      list: async () => [reading],
      read: async () => reading,
      complete: async (_id, request) => {
        attempts.push(request);
        return attempts.length === 1 ? wrong : valid;
      },
    });
    await repo.refresh('1');
    await expect(repo.complete('1', 'Original')).rejects.toMatchObject({ kind: 'unavailable' });
    reading = wrong;
    await repo.refresh('1');
    expect(repo.snapshot('1')).toMatchObject({
      needsRetry: true,
      pendingNote: 'Original',
      task: { completed: false, revision: 7 },
    });
    await repo.retryCompletion('1');
    expect(attempts[0]).toEqual(attempts[1]);
    expect(repo.snapshot('1')).toMatchObject({ needsRetry: false, task: valid });
  });

  it('stops delivering on an account switch and rejects the late write', async () => {
    const api = new ControlledApi();
    const repo = repository(api);
    await repo.refresh('1');
    let changes = 0;
    const stop = repo.watch('1', () => changes++);
    expect(repo.subscriberCount).toBe(1);
    const writing = repo.complete('1', 'Private note');
    const rejection = expect(writing).rejects.toMatchObject({ kind: 'sessionExpired' });
    await coordinator.activate({ accountId: 'B' });
    expect(repo.isClosed).toBe(true);
    expect(repo.subscriberCount).toBe(0);
    const count = changes;
    api.writeResponse.resolve(task({ revision: 8, versionToken: 'new-token', completed: true }));
    await rejection;
    await tick();
    expect(changes).toBe(count);
    // Nothing of the old account is readable afterwards.
    expect(repo.snapshot('1').task).toBeUndefined();
    expect(repo.listSnapshot().tasks).toEqual([]);
    await expect(repo.refreshList()).rejects.toMatchObject({ kind: 'sessionExpired' });
    // Watching a closed repository is a no-op.
    repo.watch('1', () => changes++)();
    expect(repo.subscriberCount).toBe(0);
    stop();
  });

  it('keeps its authority across unsubscribing and resubscribing', async () => {
    const repo = repository(new MemoryTaskServer({ latencyMs: 0 }).forAccount(A));
    await repo.refresh('1');
    const stop = repo.watch('1', () => {});
    expect(repo.subscriberCount).toBe(1);
    stop();
    expect(repo.subscriberCount).toBe(0);
    await repo.complete('1', 'Done');
    expect(repo.snapshot('1').task!.revision).toBe(8);
  });

  it('returns the same snapshot object until the state changes', async () => {
    const repo = repository(new MemoryTaskServer({ latencyMs: 0 }).forAccount(A));
    await repo.refreshList();
    const list = repo.listSnapshot();
    const detail = repo.snapshot('1');
    expect(repo.listSnapshot()).toBe(list);
    expect(repo.snapshot('1')).toBe(detail);
    expect(list.tasks[0]).toBe(detail);
    await repo.complete('1', 'Done');
    expect(repo.listSnapshot()).not.toBe(list);
    expect(repo.snapshot('1')).not.toBe(detail);
  });

  it('rejects invalid completions without sending anything', async () => {
    const server = new MemoryTaskServer({ latencyMs: 0 });
    const repo = repository(server.forAccount(A));
    await expect(repo.complete('1', 'Not loaded yet')).rejects.toMatchObject({
      kind: 'validation',
    });
    await repo.refresh('1');
    await expect(repo.complete('1', '   ')).rejects.toMatchObject({ kind: 'validation' });
    await expect(repo.retryCompletion('1')).rejects.toMatchObject({ kind: 'validation' });
    expect(server.completionRequests).toBe(0);
  });

  it('does not tell a watcher that an earlier one removed in the same change', async () => {
    const repo = repository(new ControlledApi());
    await repo.refresh('1');
    let calls = 0;
    let stop = () => {};
    repo.watch('1', () => stop());
    stop = repo.watch('1', () => {
      calls += 1;
    });
    calls = 0;
    await repo.refresh('1');
    expect(calls).toBe(0);
  });

  it('sends the completion and tells every watcher when one watcher throws', async () => {
    const api = new ControlledApi();
    const repo = repository(api);
    await repo.refresh('1');
    const reported = await collectUnhandled(async () => {
      let failing = true;
      const seen: boolean[] = [];
      repo.watch('1', () => {
        if (failing) throw new Error('view failed');
      });
      repo.watch('1', () => seen.push(repo.snapshot('1').pending));
      const completion = repo.complete('1', 'Note');
      failing = false;
      expect(api.writes).toBe(1);
      expect(seen).toEqual([true]);
      api.writeResponse.resolve(
        task({ revision: 8, versionToken: 'new-token', completed: true, note: 'Note' }),
      );
      await completion;
      await tick();
      expect(repo.snapshot('1').pending).toBe(false);
      expect(repo.snapshot('1').task?.completed).toBe(true);
    });
    expect(reported).toEqual(['view failed']);
  });

  it('finishes a read when a watcher throws as it starts', async () => {
    const repo = repository(new ControlledApi());
    const reported = await collectUnhandled(async () => {
      repo.watch('1', () => {
        throw new Error('view failed');
      });
      await tick();
      expect(repo.snapshot('1').loading).toBe(false);
      expect(repo.snapshot('1').task?.id).toBe('1');
    });
    expect(reported).toEqual(['view failed', 'view failed']);
  });
});

/**
 * The rules in docs/architecture.doc.jsonl, "Requests in flight and a reloaded list": server records and
 * unanswered requests are kept apart, share one key, and are combined only when read.
 */
describe('SessionTaskRepository: a reloaded list and a request that is not yet answered', () => {
  let coordinator: SessionCoordinator;
  beforeEach(async () => {
    coordinator = new SessionCoordinator();
    await coordinator.activate({ accountId: 'A' });
  });
  afterEach(() => coordinator.dispose());

  /** Every list and write response is released by hand, in the order the test chooses. */
  function setup() {
    const lists: ReturnType<typeof deferred<Task[]>>[] = [];
    const writes: { resolve(task: Task): void; reject(error: unknown): void }[] = [];
    const repo = new SessionTaskRepository({
      session: coordinator.state.session!,
      api: {
        list: () => {
          const response = deferred<Task[]>();
          lists.push(response);
          return response.promise;
        },
        read: async (id) => task({ id }),
        complete: () => new Promise<Task>((resolve, reject) => writes.push({ resolve, reject })),
      },
      newOperationId: () => 'operation',
    });
    const reload = async (tasks: Task[]) => {
      const done = repo.refreshList();
      lists.at(-1)!.resolve(tasks);
      await done;
    };
    return { repo, writes, reload };
  }
  const open = [task(), task({ id: '2' })];
  const done = task({ revision: 8, versionToken: 'v8', completed: true, note: 'Done' });
  const completedIds = (repo: SessionTaskRepository) =>
    repo
      .listSnapshot()
      .tasks.filter((item) => item.task?.completed)
      .map((item) => item.task!.id);

  it('shows each item once with its request applied, whichever of the list and the response arrives first', async () => {
    const { repo, writes, reload } = setup();
    await reload(open);
    const completing = repo.complete('1', 'Done');

    // The whole list is reloaded while the request is in flight; the server has not applied it.
    await reload(open);
    let list = repo.listSnapshot();
    expect(list.tasks.map((item) => item.task?.id)).toEqual(['1', '2']);
    expect(list.tasks[0]).toMatchObject({ pending: true, task: { completed: true, note: 'Done' } });
    expect(completedIds(repo)).toEqual(['1']);

    // Reloaded again, and this time the server already shows the result. Still one item, once.
    await reload([done, open[1]!]);
    expect(completedIds(repo)).toEqual(['1']);
    expect(repo.snapshot('1').pending).toBe(true);

    // The response ends the request; nothing is left pending and nothing is counted twice.
    writes[0]!.resolve(done);
    await completing;
    list = repo.listSnapshot();
    expect(list.tasks.map((item) => item.task?.id)).toEqual(['1', '2']);
    expect(list.tasks[0]).toMatchObject({ pending: false, needsRetry: false });
    expect(list.tasks[0]!.pendingNote).toBeUndefined();
    expect(completedIds(repo)).toEqual(['1']);
  });

  it('rolls back by dropping the request, with no copy of the item to repair', async () => {
    const { repo, writes, reload } = setup();
    await reload(open);
    const completing = repo.complete('1', 'Done');
    await reload(open);
    writes[0]!.reject(new AppFailure('validation'));
    await expect(completing).rejects.toMatchObject({ kind: 'validation' });
    expect(completedIds(repo)).toEqual([]);
    expect(repo.snapshot('1')).toMatchObject({ pending: false, needsRetry: false });
  });

  it('keeps an unanswered request through a reload that does not show it, and ends it on one that does', async () => {
    const { repo, writes, reload } = setup();
    await reload(open);
    const completing = repo.complete('1', 'Done');
    writes[0]!.reject(new AppFailure('unavailable'));
    await expect(completing).rejects.toMatchObject({ kind: 'unavailable' });

    // The outcome is unknown and the server does not show it: the request stays, unapplied.
    await reload(open);
    expect(repo.snapshot('1')).toMatchObject({ needsRetry: true, pendingNote: 'Done' });
    expect(completedIds(repo)).toEqual([]);

    // The server shows it: the request is over without being sent again.
    await reload([done, open[1]!]);
    expect(repo.snapshot('1')).toMatchObject({ needsRetry: false, task: { completed: true } });
    expect(repo.snapshot('1').failure).toBeUndefined();
    expect(completedIds(repo)).toEqual(['1']);
    expect(writes).toHaveLength(1);
  });
});

describe('MemoryTaskServer', () => {
  it('isolates failure injection and idempotency by account', async () => {
    const server = new MemoryTaskServer({ latencyMs: 0 });
    const a = { accountId: 'A' };
    const b = { accountId: 'B' };
    server.simulateNextCompletion(a, 'reject');
    const apiB = server.forAccount(b);
    const beforeB = await apiB.read('1');
    const completedB = await apiB.complete('1', {
      note: 'B only',
      etag: beforeB.versionToken,
      operationId: 'same-operation',
    });
    expect(completedB.note).toBe('B only');
    const apiA = server.forAccount(a);
    const beforeA = await apiA.read('1');
    // A's armed rejection is still waiting, and B's stored result is not replayed to A.
    await expect(
      apiA.complete('1', {
        note: 'A only',
        etag: beforeA.versionToken,
        operationId: 'same-operation',
      }),
    ).rejects.toMatchObject({ kind: 'validation' });
    const completedA = await apiA.complete('1', {
      note: 'A only',
      etag: beforeA.versionToken,
      operationId: 'same-operation',
    });
    expect(completedA.note).toBe('A only');
    expect(completedA.title.startsWith('A:')).toBe(true);
    // Replaying an operation id with a different payload is refused.
    await expect(
      apiA.complete('1', {
        note: 'Different',
        etag: beforeA.versionToken,
        operationId: 'same-operation',
      }),
    ).rejects.toMatchObject({ kind: 'validation' });
    // A stale precondition is a conflict.
    await expect(
      apiA.complete('2', { note: 'Stale', etag: '"old"', operationId: 'another-operation' }),
    ).rejects.toMatchObject({ kind: 'conflict' });
  });
});

describe('SessionTaskRepository edge cases', () => {
  it('resolves needsRetry when refresh observes completion and keeps read errors separate from write errors', async () => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate({ accountId: 'A' });
    const server = new MemoryTaskServer({ latencyMs: 0 });
    const api = server.forAccount({ accountId: 'A' });
    const repo = new SessionTaskRepository({
      session: coordinator.state.session!,
      api,
      newOperationId: () => 'op-lost',
      diagnostics: coordinator.diagnostics,
    });
    await repo.refreshList();
    server.simulateNextCompletion({ accountId: 'A' }, 'loseResponse');
    await expect(repo.complete('1', 'Stored note')).rejects.toMatchObject({ kind: 'unavailable' });

    expect(repo.snapshot('1').needsRetry).toBe(true);
    expect(repo.snapshot('1').pendingNote).toBe('Stored note');
    expect(repo.snapshot('1').readFailure).toBeUndefined();
    expect(repo.snapshot('1').failure).toBe('unavailable');

    await repo.refresh('1');
    const resolved = repo.snapshot('1');
    expect(resolved.task?.completed).toBe(true);
    expect(resolved.task?.note).toBe('Stored note');
    expect(resolved.needsRetry).toBe(false);
    expect(resolved.failure).toBeUndefined();
    expect(resolved.pendingNote).toBeUndefined();
    await coordinator.dispose();
  });

  it('does not leave initial list stuck empty if a write starts while initial refreshList is in flight', async () => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate({ accountId: 'A' });
    const api = new ControlledApi();
    const repo = new SessionTaskRepository({
      session: coordinator.state.session!,
      api,
      newOperationId: () => 'op-race',
    });
    const listPromise = repo.refreshList();
    await repo.refresh('1');
    const writePromise = repo.complete('1', 'First');
    api.writeResponse.resolve(
      task({ revision: 8, versionToken: 'v8', completed: true, note: 'First' }),
    );
    await writePromise;
    api.listResponse.resolve([task(), task({ id: '2', title: 'Second', revision: 1 })]);
    await listPromise;

    const list = repo.listSnapshot();
    expect(list.loaded).toBe(true);
    expect(list.tasks.map((item) => item.task?.id)).toEqual(['1', '2']);
    expect(list.tasks[0]?.task?.completed).toBe(true);
    await coordinator.dispose();
  });

  it('surfaces conflict when refresh observes someone else completed the task during needsRetry', async () => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate({ accountId: 'A' });
    let loseNext = true;
    let externalTask: Task | null = null;
    const baseApi = new MemoryTaskServer({ latencyMs: 0 }).forAccount({ accountId: 'A' });
    const repo = new SessionTaskRepository({
      session: coordinator.state.session!,
      api: {
        list: baseApi.list,
        read: async (id) => externalTask ?? baseApi.read(id),
        complete: async (id, req) => {
          if (loseNext) {
            loseNext = false;
            throw new AppFailure('unavailable');
          }
          return baseApi.complete(id, req);
        },
      },
      newOperationId: () => 'op-conflict',
    });
    await repo.refresh('1');
    await expect(repo.complete('1', 'My note')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(repo.snapshot('1').needsRetry).toBe(true);

    externalTask = task({
      revision: 9,
      versionToken: 'v9',
      completed: true,
      note: 'Completed by someone else',
    });
    await repo.refresh('1');
    const conflicted = repo.snapshot('1');
    expect(conflicted.needsRetry).toBe(false);
    expect(conflicted.failure).toBe('conflict');
    await coordinator.dispose();
  });
});
