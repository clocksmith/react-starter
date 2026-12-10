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
panel editor, then make two requested changes. Each starter got four runs. At each step, a fresh
Claude Sonnet 5.5 agent picked up the submitted code without seeing the previous agent’s
conversation. Hidden automated tests decided whether a run could move on: 66 checks after the
build, 84 after the first change, and 94 after the second. Later steps also checked that earlier
behavior still worked. How large a difference had to be to count was fixed before the run.

Four runs per starter. Values are medians at the final step unless the row says otherwise.

| Measure                                        | Vanilla |   React | Counts as a difference?                  |
| ---------------------------------------------- | ------: | ------: | ---------------------------------------- |
| Runs that passed all three steps               |  4 of 4 |  4 of 4 | No                                       |
| Gzipped JavaScript shipped                     | 10.7 KB | 76.4 KB | Yes                                      |
| Time until ready on a cold load                |  143 ms |  199 ms | No. 56 ms sooner; the minimum was 100 ms |
| Typing delay on a slowed CPU (75th percentile) | 29.8 ms | 29.5 ms | No                                       |
| Output tokens the agent used                   |  12,899 |  15,671 | No. 18% fewer; the minimum was 25%       |
| Lines the agent added                          |     165 |     243 | No minimum was set                       |
| Average cost per finished app, all three steps |   $1.52 |   $1.68 | No. Vanilla was cheaper in 3 of 4 pairs  |

What that shows:

- **Size is the solid result.** The gap held at 65.7 KB while each app grew by 1.2 KB across the
  two changes. That points to a fixed cost of React’s runtime, not of the app code, so it matters
  less as an app grows.
- **Vanilla was ready sooner at every step, by too little to count.** It led by 52 to 68 ms
  (27 to 34%), and the two starters’ ranges never overlapped. The minimum set beforehand was
  100 ms, so the study does not claim it. Typing delay was the same.
- **The agent wrote less for vanilla at every step, never by enough to count.** Vanilla runs used
  9 to 18% fewer output tokens and added 20 to 32% fewer lines, and cost 10% less overall. Four
  runs cannot establish differences that small.

Hold these against the result:

- The benchmark bundled and minified the vanilla app with esbuild before measuring it. The vanilla
  starter has no build step of its own. This starter was built by its own Vite pipeline.
- Vanilla was timed first in every pair, so an effect of order cannot be ruled out.
- One model, one app, desktop Chromium, and four runs per starter.
- An [earlier round](https://github.com/clocksmith/gamma/blob/218562e48e7626ccd5cd86385a2b9bb93e80913c/projects/ui_default_bench/stage1/RESULT.md)
  on a different task went the other way at the first step. This starter passed it in 3 of 3 runs
  and that week’s plain JavaScript vanilla starter in 0 of 3. No React run finished all three
  steps. Three runs cannot separate the starters.

[Full results and method](https://github.com/clocksmith/gamma/blob/3d2f628a8a3f5b03d7c373d5c538bdc12e09bbf5/projects/ui_default_bench/stage2/RESULT.md)

The [Stage 3 setup](https://github.com/clocksmith/gamma/tree/main/projects/ui_default_bench/stage3) is for a separate comparison on a new task. The scored study has not run.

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
