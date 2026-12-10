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

[Starter CI](https://github.com/clocksmith/react-starter/actions/workflows/check.yml) verifies the
starter itself. It is separate from the comparison below.

## How it compares with the vanilla starter

We ran one controlled comparison with the
[vanilla starter](https://github.com/clocksmith/vanilla-web-starter). The task: build a shared
panel editor, then make two requested changes. At each step, a fresh Claude Sonnet 5.5 agent
picked up the submitted code without seeing the previous agent’s conversation. Hidden automated
tests decided whether a run could move on: 66 checks after the build, 84 after the first change,
and 94 after the second. All four runs of each starter passed all three steps.

Four runs per starter. We list the numbers; judge the differences yourself.



The 75th percentile is taken across the four runs, so it sits close to the second-highest run.

- Across the three steps the agent wrote 1,645 to 1,804 lines for React and 1,263 to 1,348 for
  vanilla, and 68.2k to 76.9k output tokens against 59.6k to 69.3k. Vanilla was cheaper in three
  of the four matched pairs.
- The 65.7 KB gap in gzipped JavaScript stayed the same while each app grew by 1.2 KB across the
  two changes. That points to a fixed cost of React’s runtime, so it matters less as an app grows.
- React’s cold-load times (181 to 204 ms) and vanilla’s (132 to 163 ms) did not overlap. Typing
  delay was within half a millisecond.
- React rendered about 7% fewer DOM nodes for the same app.

Hold these against the result:

- The benchmark bundled and minified the vanilla app with esbuild before measuring it. The vanilla
  starter has no build step of its own. This starter was built by its own Vite pipeline.
- Vanilla was timed first in every pair, so an effect of order cannot be ruled out.
- One model, one app, desktop Chromium, and four runs per starter. The agent’s working time was
  recorded on a machine under other load.
- An [earlier round](https://github.com/clocksmith/gamma/blob/218562e48e7626ccd5cd86385a2b9bb93e80913c/projects/ui_default_bench/stage1/RESULT.md)
  on a different task went the other way at the first step. This starter passed it in 3 of 3 runs
  and that week’s plain JavaScript vanilla starter in 0 of 3. No React run finished all three
  steps. Three runs cannot separate the starters.

[Method and the thresholds set before the run](https://github.com/clocksmith/gamma/blob/3d2f628a8a3f5b03d7c373d5c538bdc12e09bbf5/projects/ui_default_bench/stage2/RESULT.md) ·
[every run’s numbers](https://github.com/clocksmith/gamma/blob/2703df060206841d786820cbe613f3403002241f/projects/ui_default_bench/stage2/RUN-STATS.md)

A [second comparison](https://github.com/clocksmith/gamma/tree/main/projects/ui_default_bench/stage3) on a new task is set up and has not run.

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
