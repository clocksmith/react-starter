// @vitest-environment jsdom
import { AppFailure, SessionCoordinator } from '@react-starter/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localWorkspaceAuth } from '../src/app/auth';
import { createDemoServices, StarterRoot } from '../src/app/StarterRoot';
import { SessionTaskRepository } from '../src/features/tasks/infrastructure/sessionTaskRepository';
import { MemoryTaskServer } from '../src/features/tasks/infrastructure/memoryTaskServer';
import { createBrowserTaskPersistence } from '../src/features/tasks/infrastructure/taskPersistence';
import { createHttpTaskApi } from '../src/features/tasks/infrastructure/httpTaskApi';
import { Strings } from '../src/l10n/strings';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const account = { accountId: 'A' };
const example = {
  id: '1',
  title: 'A: Plan',
  revision: 1,
  versionToken: '"t-1"',
  completed: false,
  note: '',
};
const request = { note: 'Done', etag: '"task-1-7"', operationId: 'once' };
const local = () => createBrowserTaskPersistence(() => localStorage, 'test/demo/v1');

describe('template plugins', () => {
  it('persists completed demo records and idempotency receipts across new servers; scopes by account and tenant', async () => {
    const first = new MemoryTaskServer({ latencyMs: 0, persistence: local() });
    first.simulateNextCompletion(account, 'loseResponse');
    await expect(first.forAccount(account).complete('1', request)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    const second = new MemoryTaskServer({ latencyMs: 0, persistence: local() });
    const result = await second.forAccount(account).complete('1', request);
    expect(result).toMatchObject({ note: 'Done', completed: true, revision: 8 });
    await expect(
      second.forAccount(account).complete('1', { ...request, note: 'different' }),
    ).rejects.toMatchObject({ kind: 'validation' });
    expect(await second.forAccount(account).read('1')).toEqual(result);
    expect(await second.forAccount({ accountId: 'B' }).read('1')).toMatchObject({
      completed: false,
      note: '',
    });
    expect(await second.forAccount({ ...account, tenantId: 'other' }).read('1')).toMatchObject({
      completed: false,
      note: '',
    });
  });

  it('reports a storage failure without claiming a completed write', async () => {
    const persistence = createBrowserTaskPersistence(() => ({
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    }));
    const server = new MemoryTaskServer({ latencyMs: 0, persistence });
    await expect(server.forAccount(account).complete('1', request)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(await server.forAccount(account).read('1')).toMatchObject({
      completed: false,
      note: '',
    });
  });

  it('loads saved data through the actual app on remount without retaining sign-in', async () => {
    const user = userEvent.setup();
    // Use the same browser persistence plugin as createBrowserServices but zero synthetic latency.
    const factory = () => createDemoServices({ latencyMs: 0, persistence: local() });
    const run = () =>
      render(
        <StrictMode>
          <StarterRoot createServices={factory} />
        </StrictMode>,
      );
    const first = run();
    await user.click(await screen.findByRole('button', { name: Strings.accountA }));
    await user.click(await screen.findByRole('button', { name: /A: Plan the first release/ }));
    await user.type(await screen.findByRole('textbox', { name: Strings.note }), 'Saved note');
    await user.click(await screen.findByRole('button', { name: Strings.complete }));
    await screen.findByText('Saved note');
    first.unmount();
    run();
    await user.click(await screen.findByRole('button', { name: Strings.accountA }));
    const tile = await screen.findByRole('button', { name: /A: Plan the first release/ });
    expect(within(tile).getByText(Strings.completed)).toBeTruthy();
  });

  it('can replace sign-in with a single local workspace', async () => {
    const user = userEvent.setup();
    render(
      <StarterRoot
        createServices={() => createDemoServices({ latencyMs: 0, auth: localWorkspaceAuth })}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Open local workspace' }));
    expect(
      await screen.findByRole('button', { name: /guest: Plan the first release/ }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: Strings.accountA })).toBeNull();
    expect(screen.queryByRole('button', { name: Strings.accountB })).toBeNull();
  });

  it('binds same-origin transport to session scope and maps server failures', async () => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate(account);
    const session = coordinator.state.session!;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(example), { status: 200 }))
      .mockResolvedValueOnce(new Response('', { status: 412 }));
    const api = createHttpTaskApi(session, { request: fetcher });
    expect(await api.read('1')).toEqual(example);
    await expect(api.complete('1', request)).rejects.toMatchObject({ kind: 'conflict' });
    expect(fetcher.mock.calls[1]?.[0]).toBe('/api/tasks/1/complete');
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'If-Match': request.etag, 'Idempotency-Key': request.operationId },
      body: JSON.stringify({ note: request.note }),
    });
    const signal = fetcher.mock.calls[1]?.[1]?.signal;
    api.close?.();
    expect(signal?.aborted).toBe(false); // Completed attempts are no longer attached to the transport.
    await expect(api.read('1')).rejects.toBeInstanceOf(AppFailure);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(() => createHttpTaskApi(session, { base: '//bad.test' })).toThrow();
    await coordinator.dispose();
  });

  it('rejects a response delivered after the old session has been revoked', async () => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate(account);
    let respond!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending);
    const api = createHttpTaskApi(coordinator.state.session!, { request: fetcher });
    const response = api.read('1');
    const check = expect(response).rejects.toMatchObject({ kind: 'sessionExpired' });
    await coordinator.activate({ accountId: 'B' });
    respond(new Response(JSON.stringify(example), { status: 200 }));
    await check;
    await coordinator.dispose();
  });
});

describe('HTTP mutation acknowledgment and deadlines', () => {
  const original = { ...example, versionToken: 'original-version' };
  const saved = {
    ...original,
    completed: true,
    note: 'Done',
    revision: 2,
    versionToken: 'saved-version',
  };
  const operation = {
    note: 'Done',
    etag: original.versionToken,
    revision: original.revision,
    operationId: 'one-operation',
  };
  const ok = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  const hanging = <T,>() => new Promise<T>(() => {});
  const setup = async (fetcher: typeof fetch, timeoutMs = 15_000) => {
    const coordinator = new SessionCoordinator();
    await coordinator.activate(account);
    const api = createHttpTaskApi(coordinator.state.session!, { request: fetcher, timeoutMs });
    const nextOperationId = vi.fn(() => 'one-operation');
    const repo = new SessionTaskRepository({
      session: coordinator.state.session!,
      api,
      newOperationId: nextOperationId,
    });
    return { coordinator, api, repo, nextOperationId };
  };
  it.each([
    ['malformed shape', { id: '1', completed: true }],
    ['unchanged task', original],
    ['wrong id', { ...saved, id: '2' }],
    ['wrong note', { ...saved, note: 'Different note' }],
    ['not completed', { ...saved, completed: false }],
    ['unchanged version', { ...saved, versionToken: original.versionToken }],
    ['missing version', { ...saved, versionToken: '' }],
    ['unchanged revision', { ...saved, revision: original.revision }],
    ['regressed revision', { ...saved, revision: 0 }],
  ])('rejects HTTP 200 with %s', async (_name, body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(body));
    const { coordinator, api } = await setup(fetcher);
    await expect(api.complete('1', operation)).rejects.toMatchObject({ kind: 'unavailable' });
    await coordinator.dispose();
  });
  it('rejects invalid JSON and preserves the original mutation identity on a valid replay', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok(original))
      .mockResolvedValueOnce(new Response('{', { status: 200 }))
      .mockResolvedValueOnce(ok(original))
      .mockResolvedValueOnce(ok(saved));
    const { coordinator, repo, nextOperationId } = await setup(fetcher);
    await repo.refresh('1');
    await expect(repo.complete('1', 'Done')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(repo.snapshot('1')).toMatchObject({
      pending: false,
      needsRetry: true,
      pendingNote: 'Done',
      task: { completed: false },
    });
    await expect(repo.retryCompletion('1')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(repo.snapshot('1')).toMatchObject({ needsRetry: true, pendingNote: 'Done' });
    await repo.retryCompletion('1');
    expect(repo.snapshot('1')).toMatchObject({ pending: false, needsRetry: false, task: saved });
    expect(nextOperationId).toHaveBeenCalledTimes(1);
    for (const call of fetcher.mock.calls.slice(1)) {
      expect(call[1]).toMatchObject({
        body: JSON.stringify({ note: 'Done' }),
        headers: { 'If-Match': 'original-version', 'Idempotency-Key': 'one-operation' },
      });
    }
    await coordinator.dispose();
  });
  it.each(['headers', 'body'] as const)(
    'times out hanging %s, retains the draft and retries with same operation',
    async (stage) => {
      vi.useFakeTimers();
      const hung =
        stage === 'headers'
          ? hanging<Response>()
          : Promise.resolve({ ok: true, json: () => hanging<unknown>() } as Response);
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(ok(original))
        .mockReturnValueOnce(hung)
        .mockResolvedValueOnce(ok(saved));
      const { coordinator, repo, nextOperationId } = await setup(fetcher, 50);
      await repo.refresh('1');
      const writing = repo.complete('1', 'Done');
      const rejected = expect(writing).rejects.toMatchObject({ kind: 'unavailable' });
      await vi.advanceTimersByTimeAsync(49);
      expect(repo.snapshot('1').pending).toBe(true);
      const signal = fetcher.mock.calls[1]?.[1]?.signal;
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(signal?.aborted).toBe(true);
      expect(repo.snapshot('1')).toMatchObject({
        pending: false,
        needsRetry: true,
        pendingNote: 'Done',
        task: { completed: false },
      });
      expect(vi.getTimerCount()).toBe(0);
      await repo.retryCompletion('1');
      expect(nextOperationId).toHaveBeenCalledTimes(1);
      expect(repo.snapshot('1')).toMatchObject({ needsRetry: false, task: saved });
      expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual(fetcher.mock.calls[2]?.[1]?.headers);
      expect(fetcher.mock.calls[1]?.[1]?.body).toEqual(fetcher.mock.calls[2]?.[1]?.body);
      expect(vi.getTimerCount()).toBe(0);
      await coordinator.dispose();
    },
  );
  it.each(['headers', 'body'] as const)(
    'cancels hanging %s immediately on session revocation, without waiting for deadline',
    async (stage) => {
      vi.useFakeTimers();
      const hung =
        stage === 'headers'
          ? hanging<Response>()
          : Promise.resolve({ ok: true, json: () => hanging<unknown>() } as Response);
      const fetcher = vi.fn<typeof fetch>().mockReturnValue(hung);
      const { coordinator, api } = await setup(fetcher, 50);
      const response = api.read('1');
      const rejected = expect(response).rejects.toMatchObject({ kind: 'sessionExpired' });
      const signal = fetcher.mock.calls[0]?.[1]?.signal;
      await coordinator.activate({ accountId: 'B' });
      await rejected;
      expect(signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await coordinator.dispose();
    },
  );
  it('rejects a non-cooperative request on explicit transport closure', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(hanging<Response>());
    const { coordinator, api } = await setup(fetcher);
    const response = api.read('1');
    const rejected = expect(response).rejects.toMatchObject({ kind: 'sessionExpired' });
    api.close?.();
    await rejected;
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await coordinator.dispose();
  });
});
