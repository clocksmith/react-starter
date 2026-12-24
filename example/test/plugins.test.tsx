// @vitest-environment jsdom
import { AppFailure, SessionCoordinator } from '@react-starter/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localWorkspaceAuth } from '../src/app/auth';
import { createDemoServices, StarterRoot } from '../src/app/StarterRoot';
import { MemoryTaskServer } from '../src/features/tasks/infrastructure/memoryTaskServer';
import { createBrowserTaskPersistence } from '../src/features/tasks/infrastructure/taskPersistence';
import { createHttpTaskApi } from '../src/features/tasks/infrastructure/httpTaskApi';
import { Strings } from '../src/l10n/strings';

afterEach(() => {
  cleanup();
  localStorage.clear();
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
    expect(signal?.aborted).toBe(true);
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
