# React starter

A complete React application template: reusable **core** and **ui**, one feature-driven task
journey, and replaceable authentication, persistence, transport and recovery plugins.
State and lifecycle use React's built-in hooks; no extra state library.

The project targets Node **22**, React **19** (with React Compiler enabled in Vite) and TypeScript in strict mode. `.nvmrc` records the
Node pin; `package-lock.json` records dependency resolution.

| Location        | Owns                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Framework-free session lifecycle, revocable session handles, typed failures, safe diagnostics, `createStore`, `followAfterLoad`, `createHistory`        |
| `packages/ui`   | Theme tokens, layout, accessible controls ([list](packages/ui/README.md)), store hooks (`useStoreSelector`, `useOwned`, `useLatest`, `useFollowBottom`) |
| `example`       | App bootstrap, context composition, task models, repository reconciliation, local and HTTP transports, navigation, local drafts                         |
| `tool`          | Formatting, type checks, boundary checks, tests, independent consumer verification                                                                      |

Neither package depends on a state or query library, and `core` does not depend on React. The
example uses built-in React hooks (`useContext`, `useEffect`, `useState`, `useSyncExternalStore`)
with task reconciliation in plain TypeScript infrastructure; see
[React hooks and query caches](docs/architecture.md#react-hooks-and-query-caches) for the rules.

## Run and verify

```sh
npm ci
bash tool/check.sh     # the full gate
npm run dev            # build the packages, then serve the example
```

`tool/check.sh` runs, in order: Prettier, the TypeScript build of all three workspaces, a type
check of the tests, the architecture check, every test (including the checker's negative
fixtures), the independent consumer, a production build of the example, the smoke tool's
self-test, and the browser smoke of the built example. The last two need a Chromium; without one
they print `SKIPPED:` and the gate says so, unless `CHROME_REQUIRED=1` makes that a failure.
`npm run check:quick` stops after the tests.

Run one part while working:

```sh
npm run build          # tsc -b: packages first, then the example
npm test               # all tests
npx vitest run packages/core
npm run boundaries
npm run verify:consumer
```

The example imports the packages through their built output, so run `npm run build` (or
`npx tsc -b --watch`) after changing a package.

Unit and component tests run in Node and jsdom. They do not establish real-browser behavior,
assistive-technology behavior, or anything about a real server.

[Starter CI](https://github.com/clocksmith/react-starter/actions/workflows/check.yml) verifies the
starter itself. It is separate from the comparison below.

## Plugins: replace adapters, keep the application

| Capability     | Included runnable default                                                                     | Replace or disable                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Authentication | Synthetic account chooser, revocable sessions                                                 | Supply an `AuthPlugin` that verifies server identity, or `localWorkspaceAuth` (one local-only workspace). |
| Persistence    | Account-scoped browser demo task snapshots and idempotency receipts                           | Omit persistence for deterministic in-memory tests; use server-owned storage for real data.               |
| Transport      | Local task adapter with latency and failure simulation                                        | Use `createHttpTaskApi(session)` for a same-origin server; no browser-held credentials are required.      |
| Recovery       | Session-owned repository, optimistic state, version conflicts, idempotent retries and cleanup | Inject a different repository factory where the feature needs another policy.                             |

The browser demo **saves synthetic task data across reloads**, not credentials, sign-in state or
unsent private drafts. Local persistence is single-tab reference behavior, not a secure database.
Safe mock adapters remain explicit; they do not authenticate real users.
[Read the plugin guide, including the HTTP wire contract and setup](docs/plugins.md).

## How it compares with the vanilla starter

React offers strict TypeScript, familiar components, React Compiler and conventional npm package
interop. The vanilla alternative runs directly in the browser without a build step or runtime
dependencies. Both passed every hidden check in our controlled panel-editor study. Vanilla
shipped less JavaScript and used fewer generated lines and tokens; neither established a general
working-speed or correctness advantage.

[Read the technical case for React, measured results and limits](docs/comparison.md).

## Consume from another app

The packages are private and unpublished. Build them here first (`npm ci && npm run build`), then
depend on them by path from a sibling checkout:

```json
{
  "dependencies": {
    "@react-starter/core": "file:../react_starter/packages/core",
    "@react-starter/ui": "file:../react_starter/packages/ui"
  }
}
```

Use the public entries only:

```tsx
import { useSyncExternalStore } from 'react';
import { SessionCoordinator } from '@react-starter/core';
import { UiTheme, NoticeHost, PageSurface, ActionButton } from '@react-starter/ui';
import '@react-starter/ui/styles.css'; // once, at the app root

const coordinator = new SessionCoordinator();

export function App() {
  const state = useSyncExternalStore(
    coordinator.subscribe,
    () => coordinator.state,
    () => coordinator.state,
  );
  return (
    <UiTheme seedColor="#315b54">
      <NoticeHost>
        <PageSurface title="App">
          <ActionButton
            label={state.status === 'ready' ? 'Ready' : 'Sign in'}
            pendingLabel="Switching"
            onPress={() => void coordinator.activate({ accountId: 'A' })}
          />
        </PageSurface>
      </NoticeHost>
    </UiTheme>
  );
}
```

Each package's `exports` field makes every other path unimportable, and
`tool/verify_consumer.mjs` proves it from a throwaway project. Note that `SessionGate` in
`example/src/app/SessionGate.tsx` is an example pattern to copy, not a package export.

The names are scoped because unscoped `core` and `ui` already exist on the public npm registry;
a scope removes any chance of installing someone else's package by mistake.

## What is real and what is not

- Accounts are synthetic: "A" and "B", with no authentication.
- The default task server runs in the page, with simulated latency and two failure modes for the
  recovery flows. It saves demo tasks to browser storage; tests keep them in memory.
- `createHttpTaskApi` is a real HTTP client, tested against a stand-in for `fetch`, not a server.
- There is no URL router; navigation is state inside the session boundary.
- There is no production sign-in, server or storage.

See [the architecture contract](docs/architecture.md) for ownership, lifecycle rules and what the
checks do and do not prove.

## Influences

- Inspired by [@oclbdk](https://github.com/oclbdk) and clocksmash, which shaped the structure and
  direction of this starter.
