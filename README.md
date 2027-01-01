# React starter

A production application template in React 19 and strict TypeScript: reusable core and UI packages,
accessible components, explicit session lifetimes, and replaceable application adapters.

The bet: React's battle-tested component model and ecosystem are worth the dependencies and build
step when a growing app can use them. A developer or coding agent can use familiar JSX, hooks, libraries and
tools instead of learning a new rendering runtime. Type checks catch contract mistakes before the
browser runs the app. React is established; this template is still small. [Compare the starters,
their tradeoffs and the evidence](docs/comparison.doc.jsonl).

The project targets Node 22, React 19 with React Compiler enabled in Vite, and strict TypeScript.
`.nvmrc` records the Node pin; `package-lock.json` records dependency resolution.

| Location        | Owns                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Framework-free session lifecycle, revocable session handles, typed failures, safe diagnostics, `createStore`, `followAfterLoad`, `createHistory`        |
| `packages/ui`   | Theme tokens, layout, accessible controls ([list](packages/ui/README.md)), store hooks (`useStoreSelector`, `useOwned`, `useLatest`, `useFollowBottom`) |
| `example`       | App bootstrap, context composition, task models, repository reconciliation, local and HTTP transports, navigation, local drafts                         |
| `tool`          | Formatting, type checks, boundary checks, tests, independent consumer verification                                                                      |

Neither package depends on a state or query library, and `core` does not depend on React. The
example uses built-in React hooks (`useContext`, `useEffect`, `useState`, `useSyncExternalStore`)
with task reconciliation in plain TypeScript infrastructure; see
[React hooks and query caches](docs/architecture.doc.jsonl) for the rules.

## Run a real application template

```sh
git clone https://github.com/clocksmith/react-starter.git
cd react-starter
npm ci
npm run dev            # build the packages, then serve the example
```

Open the URL printed by Vite. Choose sample account A or B, complete a task, reload to see saved
data, switch accounts to discard the private view, and simulate rejection or lost responses to
exercise recovery. Use sample data only: the included identities are not credential authentication.

## Verify

```sh
bash tool/check.sh     # the full gate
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
[Read the plugin guide, including the HTTP wire contract and setup](docs/plugins.doc.jsonl).

## The same app, built by an agent on each starter

| Measure (median unless noted)           |    React |  Vanilla |
| --------------------------------------- | -------: | -------: |
| Runs passing every hidden check         |   4 of 4 |   4 of 4 |
| Lines the agent wrote                   |    1,729 |    1,307 |
| Output tokens                           |   71,654 |   64,226 |
| JavaScript shipped, bundled and gzipped | 76,404 B | 10,708 B |
| Cold readiness, bundled                 | 199.2 ms | 143.4 ms |
| Typing delay (p75)                      |  29.5 ms |  29.8 ms |
| DOM nodes                               |      344 |      371 |

Vanilla shipped much less JavaScript and needed less generated code on this panel editor.
React rendered fewer DOM nodes. Both passed every hidden check; working time and typing delay
did not meaningfully separate them. The study used earlier starter commits, a single model and
a single small app, and bundled vanilla even though its starter has no build step. The unbundled
pilot was also favorable to vanilla's cold readiness. [Every run, method and limits](docs/comparison.doc.jsonl).

## The usual reasons to pick vanilla

| Reason to pick vanilla                       | Why pick React instead                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No dependencies, no build step               | React adds npm, compilation and maintenance, but offers an established ecosystem of components, routing, state tools and build tools.                               |
| The browser runs the source directly         | Strict TypeScript checks parameter and return contracts before execution. The package builds generate declarations from the implementation.                         |
| Explicit DOM updates and teardown            | React components describe the view; React reconciles it. Session ownership and effect cleanup still need deliberate design.                                         |
| A small local runtime to read in one sitting | JSX and hooks are common conventions with extensive documentation, existing code and a familiar onboarding path.                                                    |
| Less JavaScript shipped                      | The small-app study favored vanilla. React's runtime cost may be worthwhile when existing components and integrations matter.                                       |
| Browser APIs rather than framework APIs      | React components interoperate with a large library ecosystem. Vite and npm provide conventional tooling, and React frameworks offer server rendering and hydration. |

This starter includes React Compiler through Vite and conventional npm package entries. It does
not include a router, a query library or a server-rendering framework: add them only when the
application needs them. The full-sized comparison remains open. [The technical case for React,
the full comparison and evidence](docs/comparison.doc.jsonl).

## Consume from another app

The packages are private and unpublished. Build them here first (`npm ci && npm run build`), then
depend on them by path from a sibling checkout:

```json
{
  "dependencies": {
    "@react-starter/core": "file:../react-starter/packages/core",
    "@react-starter/ui": "file:../react-starter/packages/ui"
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

See [the architecture contract](docs/architecture.doc.jsonl) for ownership, lifecycle rules and what the
checks do and do not prove.

## Docs

- [Plugin guide](docs/plugins.doc.jsonl): authentication, persistence, transport, recovery and the HTTP contract.
- [Comparison](docs/comparison.doc.jsonl): why React, the measured results, and limits.
- [Architecture](docs/architecture.doc.jsonl): ownership and lifecycle rules.
- [UI controls](packages/ui/README.md): components, hooks and usage.

## Influences

- Inspired by [@oclbdk](https://github.com/oclbdk) and clocksmash, which shaped the structure and
  direction of this starter.
