# React starter

Reusable packages named **core** and **ui**, with a task example that consumes their public
entries. State and lifecycle rely on React's built-in hooks rather than an external state library.

The project targets Node **22**, React **19** (with React Compiler enabled in Vite) and TypeScript in strict mode. `.nvmrc` records the
Node pin; `package-lock.json` records dependency resolution.

| Location        | Owns                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Framework-free session lifecycle, revocable session handles, typed failures, safe diagnostics, `createStore`, `followAfterLoad`, `createHistory`        |
| `packages/ui`   | Theme tokens, layout, accessible controls ([list](packages/ui/README.md)), store hooks (`useStoreSelector`, `useOwned`, `useLatest`, `useFollowBottom`) |
| `example`       | App bootstrap, context composition, task models, repository reconciliation, synthetic backend, navigation, local drafts                                 |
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

Unit and component tests run in Node and jsdom. They do not establish real-browser behaviour,
assistive-technology behaviour, or anything about a real server.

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
- The server is in memory, with simulated latency and two failure modes for the recovery flows.
- There is no URL router; navigation is state inside the session boundary.
- There is no production adapter for transport, storage or credentials.

See [the architecture contract](docs/architecture.md) for ownership, lifecycle rules and what the
checks do and do not prove.
