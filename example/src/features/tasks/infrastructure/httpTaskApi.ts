import { AppFailure, type FailureKind, type SessionHandle } from '@react-starter/core';
import { acknowledgesCompletion, type Task } from '../domain/task';
import type { TaskApi } from './taskApi';
import { isTask } from './taskPersistence';

const failure = (status: number): FailureKind =>
  status === 401
    ? 'unauthenticated'
    : status === 403
      ? 'forbidden'
      : status === 409 || status === 412
        ? 'conflict'
        : status === 400 || status === 404 || status === 422
          ? 'validation'
          : status >= 500 || status === 408 || status === 429
            ? 'unavailable'
            : 'unexpected';

/** Transport plugin for a same-origin service. The server authenticates and authorizes every
 * request from its session cookie; the browser never sends a claimed account ID as authority.
 */
export function createHttpTaskApi(
  session: SessionHandle,
  options: { base?: string; request?: typeof fetch; timeoutMs?: number } = {},
): TaskApi {
  const base = options.base ?? '/api/tasks';
  if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(base))
    throw new Error('Use a same-origin absolute path');
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error('Invalid request timeout');
  const controller = new AbortController();
  const unregister = session.registerCleanup(() => controller.abort());
  const request = options.request ?? fetch;
  function requireOpen() {
    session.requireActive();
    if (controller.signal.aborted) throw new AppFailure('sessionExpired');
  }

  async function call(path: string, init?: RequestInit): Promise<unknown> {
    requireOpen();
    const attempt = new AbortController();
    let cancel!: (failure: AppFailure) => void;
    const cancellation = new Promise<never>((_resolve, reject) => {
      cancel = reject;
    });
    const abort = (failure: AppFailure) => {
      cancel(failure);
      attempt.abort();
    };
    const onClose = () => abort(new AppFailure('sessionExpired'));
    controller.signal.addEventListener('abort', onClose, { once: true });
    const timer = setTimeout(() => abort(new AppFailure('unavailable')), timeoutMs);
    const requireAttempt = () => {
      requireOpen();
      if (attempt.signal.aborted) throw new AppFailure('unavailable');
    };
    async function exchange(): Promise<unknown> {
      let response: Response;
      try {
        response = await request(base + path, {
          ...init,
          credentials: 'same-origin',
          redirect: 'error',
          signal: attempt.signal,
          cache: 'no-store',
        });
      } catch (cause) {
        requireAttempt();
        throw new AppFailure('unavailable', { cause });
      }
      requireAttempt();
      if (!response.ok) throw new AppFailure(failure(response.status));
      let body: unknown;
      try {
        body = await response.json();
      } catch (cause) {
        requireAttempt();
        throw new AppFailure('unavailable', { cause });
      }
      requireAttempt();
      return body;
    }
    try {
      // The deadline bounds adapters/test doubles that ignore AbortSignal as well as real fetch.
      const value = await Promise.race([exchange(), cancellation]);
      requireAttempt();
      return value;
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onClose);
    }
  }

  const decode = (value: unknown): Task => {
    if (!isTask(value)) throw new AppFailure('unavailable');
    return value;
  };
  return {
    close() {
      unregister();
      controller.abort();
    },
    async list() {
      const value = await call('');
      if (!Array.isArray(value)) throw new AppFailure('unavailable');
      return value.map(decode);
    },
    async read(id) {
      const task = decode(await call('/' + encodeURIComponent(id)));
      if (task.id !== id) throw new AppFailure('unavailable');
      return task;
    },
    async complete(id, { note, etag, operationId, revision }) {
      const task = decode(
        await call('/' + encodeURIComponent(id) + '/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'If-Match': etag,
            'Idempotency-Key': operationId,
          },
          body: JSON.stringify({ note }),
        }),
      );
      if (
        !acknowledgesCompletion(task, id, {
          note,
          etag,
          ...(revision === undefined ? {} : { revision }),
        })
      )
        throw new AppFailure('unavailable');
      return task;
    },
  };
}
