import { SessionCoordinator, type SessionHandle } from '@react-starter/core';
import { useEffect, useRef, useState } from 'react';
import { MemoryTaskServer } from '../features/tasks/infrastructure/memoryTaskServer';
import {
  createBrowserTaskPersistence,
  type TaskPersistence,
} from '../features/tasks/infrastructure/taskPersistence';
import type { TaskApi } from '../features/tasks/infrastructure/taskApi';
import { demoAuth, type AuthPlugin } from './auth';
import { SessionTaskRepository } from '../features/tasks/infrastructure/sessionTaskRepository';
import { StarterApp } from './App';
import { createOperationId, ServicesProvider, type AppServices } from './composition';

/** The production composition point. Swap transport, auth and recovery without changing views. */
export function createAppServices(options: {
  auth: AuthPlugin;
  transport: (session: SessionHandle) => TaskApi;
  recovery?: AppServices['createTaskRepository'];
}): AppServices {
  const coordinator = new SessionCoordinator();
  return {
    coordinator,
    auth: options.auth,
    createTaskRepository:
      options.recovery ??
      ((session) =>
        new SessionTaskRepository({
          session,
          api: options.transport(session),
          newOperationId: createOperationId,
          diagnostics: coordinator.diagnostics,
        })),
  };
}

/** Deterministic demo transport with optional persistence; omit persistence in tests. */
export function createDemoServices(
  options: { latencyMs?: number; persistence?: TaskPersistence; auth?: AuthPlugin } = {},
): AppServices {
  const memoryServer = new MemoryTaskServer(options);
  return {
    ...createAppServices({
      auth: options.auth ?? demoAuth,
      transport: (session) => memoryServer.forAccount(session.key.identity),
    }),
    memoryServer,
  };
}

/** The runnable browser template saves only demo tasks and retry receipts across reloads. */
export function createBrowserServices(): AppServices {
  return createDemoServices({ persistence: createBrowserTaskPersistence() });
}

/**
 * Owns the external coordinator, including its asynchronous shutdown.
 *
 * The services are created in an effect and held in state. React may mount, unmount and mount
 * again in development; each mount then gets its own coordinator and disposes exactly that one.
 * `createServices` is read once per mount.
 */
export function StarterRoot({
  createServices = createBrowserServices,
}: {
  readonly createServices?: () => AppServices;
}) {
  const [services, setServices] = useState<AppServices | null>(null);
  const factory = useRef(createServices);

  useEffect(() => {
    const created = factory.current();
    setServices(created);
    return () => {
      setServices(null);
      void created.coordinator.dispose().catch(() => {});
    };
  }, []);

  if (!services) return null;
  return (
    <ServicesProvider services={services}>
      <StarterApp />
    </ServicesProvider>
  );
}
