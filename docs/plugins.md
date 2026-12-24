# Production-template plugins

The same application works with local demo data, deterministic test adapters, or services supplied at
composition. Keep the domain contract and design-system components; replace the adapter, not the
screen. No additional dependency or code generation is required.

## Run locally

Run `npm ci` and `npm run dev`. Choose account A or B, complete a task, simulate rejected writes or
lost responses, switch accounts, and reload. The default browser setup saves demo tasks and retry
receipts as an account-scoped/versioned snapshot. Reopening an account restores its committed tasks;
sign-in and unsent drafts are not saved. One browser tab owns local mutations. Do not put confidential
records, access tokens, keys, or passwords in the demo store. Clear the `react-starter/demo-tasks/v1:`
keys in browser storage to reset the demo.

## Composition points

The app entry is `example/src/main.tsx`, which renders `StarterRoot`. Supply
`createServices` to replace the browser defaults. The four plugin seams are:

- **Auth:** `AuthPlugin` in `app/auth.ts`. Choices are display labels; `prepare(session)` is the
  verification/initialization hook. It runs inside the serialized session transition before private
  UI appears. `demoAuth` permits synthetic A/B only. `localWorkspaceAuth` provides a single guest
  workspace with no server sign-in. Server identity verification, credential revocation and cleanup
  belong in a real auth implementation; register session cleanup and guard async responses.
- **Persistence:** `TaskPersistence` in feature infrastructure, with synchronous account-scoped
  `load` and `save` of a single snapshot. Browser storage stores both a completed record and its
  operation receipt in one write. Errors surface through recovery, not a silent memory fallback.
  Omit persistence in `createDemoServices()` for deterministic in-memory tests. Server storage and
  transactional writes belong to a real transport/backend.
- **Transport:** `TaskApi`, supplied as a factory for the active session. The local adapter can
  simulate rejection and response loss. `createHttpTaskApi(session)` supplies the real HTTP client.
- **Recovery:** `SessionTaskRepository` owns revision-aware reconciliation, in-flight drafts,
  retry with the same operation ID, and cleanup. A replacement repository must satisfy the
  feature's `TaskRepository` contract including stable snapshots and `close()`.

For example, local-only without browser persistence:

```tsx
import { localWorkspaceAuth } from './app/auth';
import { createDemoServices, StarterRoot } from './app/StarterRoot';

<StarterRoot createServices={() => createDemoServices({ auth: localWorkspaceAuth })} />;
```

To connect a real service, supply an app-owned auth implementation and use:

```tsx
import { createAppServices, StarterRoot } from './app/StarterRoot';
import { createHttpTaskApi } from './features/tasks/infrastructure/httpTaskApi';

// realAuth: AuthPlugin supplied by the application's verified sign-in integration
<StarterRoot
  createServices={() =>
    createAppServices({
      auth: realAuth,
      transport: (session) => createHttpTaskApi(session),
    })
  }
/>;
```

## HTTP contract

The client expects a same-origin backend with an authenticated session cookie (e.g. an
HttpOnly/Secure/SameSite-protected cookie). It sends no claimed account ID. The backend must
authenticate and authorize every route, protect mutations against CSRF, enforce version and
idempotency rules, and validate payloads. The template does not ship or provision an identity
provider, database or production server.

| Request                        | Expected response                                                       |
| ------------------------------ | ----------------------------------------------------------------------- |
| `GET /api/tasks`               | JSON array of Task objects                                              |
| `GET /api/tasks/:id`           | JSON Task                                                               |
| `POST /api/tasks/:id/complete` | JSON Task; JSON body `{note}`, headers `If-Match` and `Idempotency-Key` |

A Task has string `id`, `title`, `versionToken`, `note`; nonnegative integer `revision`;
boolean `completed`. The backend must bind idempotency receipts to the authenticated account,
operation ID and original payload/precondition; retry returns the same result, never a second
write. A successful completion must return the requested ID, completed state, exact note,
new nonempty version token, and revision advanced beyond the original request. An HTTP 200
without that acknowledgment is uncertain, not success. The repository retains the original note,
precondition and operation ID for retry. Status 401 maps to unauthenticated, 403 to forbidden, 409/412 to conflict, 400/404/422 to
validation, 408/429/5xx and network failure to unavailable. Session or repository closure aborts
requests and ignores late results. Each request has a 15-second total deadline (configurable with
`timeoutMs`), including response headers and JSON body. A timeout aborts that request, clears its
timer/listener and maps to unavailable, leaving an uncertain completion eligible for the same
operation retry. Network cancellation is not proof that a write did not happen.

The local reference and HTTP adapter tests exercise the client contract. Real sign-in, authorization,
multi-device persistence, security, and platform behavior must be verified against the chosen
backend and deployment. No benchmark or comparative advantage is asserted by adding these plugins.
