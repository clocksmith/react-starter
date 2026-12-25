# React starter

Build reusable packages `@react-starter/core` and `@react-starter/ui`, plus a runnable example
that consumes only their public entries. Keep ownership and lifecycle boundaries strict and
idiomatic to React.

## Architecture

- Follow the ownership and lifecycle rules in the [architecture contract](docs/architecture.md).
- `packages/core` is plain TypeScript: session lifecycle, typed failures, safe diagnostics, a store,
  load-then-follow and undo history. It
  imports no React, no state library, no transport client and no app feature.
- `packages/ui` contains React components, layout and accessibility. Apps supply localized text,
  the brand, navigation and feature behaviour.
- The example owns task models, repository reconciliation, transport adapters, context
  composition, the session gate and navigation.
- State uses React's built-in hooks only (no state or query library); see
  [React hooks and query caches](docs/architecture.md#react-hooks-and-query-caches) for the per-hook
  rules and guidance on scoping an optional query client inside `example/src/app/SessionGate.tsx`.
- One services context at the root; session keys isolate accounts, late work, effects and local
  drafts.
- Never put credentials or user payloads in diagnostics; use synthetic data in the example.
- Add abstractions only when a consumer exercises them; no generic CRUD framework.

## Building an app on this starter

The task example shows the patterns. To start a different app, replace `example/src/features/tasks`
and `example/src/app`, keep `example/src/main.tsx` rendering one root, and replace
`example/test/smoke.mjs` with the new app's steps. The session layer (`SessionCoordinator`,
`SessionGate`) owns resource lifetimes; use the included local workspace auth plugin when an app
has no server sign-in. Replace or disable individual plugins rather than deleting the architecture.
See [plugin composition](docs/plugins.md).

Where code goes:

| What                                                         | Where                                               |
| ------------------------------------------------------------ | --------------------------------------------------- |
| A service client or module handed to the app, plain JS or TS | `example/src/services/`                             |
| State, rules and stores with no React                        | `features/<name>/domain`, `application`             |
| Adapters over services                                       | `features/<name>/infrastructure`                    |
| A component only this app needs, with its stylesheet         | `example/src/controls/`, `features/<name>/controls` |
| Screens: read stores, compose components                     | `features/<name>/presentation`                      |
| A component any app could use                                | `packages/ui`                                       |

Screens do not render markup; components do. A component takes props and callbacks. It never
holds a service, a store or app state, and the app is never one big component: state and rules live
in `domain`, and a screen in `presentation` connects them to components. Do not put app-specific
components in `packages/ui`.

Read [packages/ui/README.md](packages/ui/README.md) before writing a component: it lists what each
one renders, so you can tell whether it fits. The package has a text field, a composer (textarea
with a submit key that is safe during IME composition), a toggle group, a status readout, a
selectable list, a log that follows the bottom without moving a reader who scrolled up, an editable
ARIA grid with keyboard navigation, a split layout, buttons, notices and loading/error content.

From state to screen:

- State that services write to lives in a `createStore` from `core`, outside React. A component
  reads the slice it shows with `useStoreSelector(store, select)`, so a change re-renders only the
  components whose slice changed. Pass `shallowEqual` when `select` builds an array or object.
- Own a store or service with `useOwned(create, dispose)`: it is created once per mount and
  disposed on unmount, including under StrictMode. Do not create one during render.
- When a service both loads a snapshot and sends events, use `followAfterLoad` from `core`: it
  subscribes first, holds events until the snapshot arrives, then applies them in order, and
  ignores everything after `stop()`.
- A re-render must never disturb focus, a caret, a selection, an IME composition or a scroll
  position. The shipped fields and grid write to the DOM only when the outside value differs from
  what the field holds; `useFollowBottom` keeps a scroller where the reader left it.
- Listeners on `document` or `window` read the newest props through `useLatest`, and every effect
  that subscribes returns its cleanup. The boundary check refuses an effect that calls
  `addEventListener`, `subscribe`, `watch`, `observe` or `setInterval` in its own body and
  never returns a value; a branch that forgets its cleanup is left to review.
- After every `await`, ignore a response that is no longer the latest one asked for.
- When a screen sends requests and also reloads its list, keep server records in one map by id
  and unanswered requests in another that points at the same ids. Compute what is shown, and
  every count, from both; never keep a second list of pending items or add two lengths. A
  reloaded list replaces the server records only, and each request ends on its own response or
  when the server record shows its result. Follow
  [requests in flight and a reloaded list](docs/architecture.md#requests-in-flight-and-a-reloaded-list)
  and test each order of arrival in plain TypeScript before building the screen.
- `useOwned` and `followAfterLoad` cover lifetime, not failure: give `followAfterLoad` an
  `onError` that stores the failure, and show it with `AsyncContent`.
- Pressing a control that replaces the page removes that control, and focus falls to the
  document. `PageSurface` moves focus to the new title; with any other page frame, move focus to
  the new page's heading or first control yourself, and check it in the browser smoke steps.
- `createHistory` in `core` keeps undo and redo order; a step can be a group of edits.

## Validation

- `tool/architecture.json` defines checked ownership; the architecture contract owns the component
  map and lifecycle rules. Change both together when deliberately moving a boundary.
- Run the touched package's tests (`npx vitest run packages/core`, `packages/ui`, `example` or
  `tool`); reserve the full `tool/check.sh` for releases and cross-package or `tool/` changes.
  `npm run check:quick` is the gate without packing, the production build and the browser.
- The gate prints one line per step and names the step that failed. A boundary error names the
  layers and their paths; move the file, do not edit `tool/architecture.json` to excuse it.
- `tool/smoke_browser.mjs` checks any app (clean load, no horizontal overflow, Tab order) and then
  runs `example/test/smoke.mjs`. Do not rewrite the tool; write the app's steps. They must operate
  the app: drive each thing a person can do at least once, including the awkward orders (type while
  data arrives, switch away and back), and check what the page shows. jsdom tests do not show
  focus, scroll or timing faults; this is the only gate step that does.
- Modules in `example/src/services/` are used as given: do not edit or reformat them.
- Formatting covers only the paths named in `.prettierignore`.
- Rebuild (`npm run build`) after changing a package before running the example or its tests.
- Add meaningful tests for lifecycle races, stale responses, cleanup and component interaction.
- Keep documentation explicit about synthetic authentication, demo-only storage, server responsibilities
  and real-browser validation. Never treat browser storage or an account selection as security.
- Do not publish packages, create remote repositories or deploy without user direction.

## Workflow

Preserve unrelated files. Use plain language and no emojis. Do not predict implementation timelines.
