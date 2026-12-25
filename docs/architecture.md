# Architecture contract

**Status:** Canonical ownership and lifecycle contract for this starter. The task reference is
implemented with synthetic accounts, persistent local demo records, an in-memory test mode and a
same-origin HTTP client adapter. Real authentication, server authorization and production storage
require a backend; no demo account or client-side session handle proves identity. See the
[plugin contract](plugins.md).

## Enforced ownership

| Boundary                 | Path                                                                    | Allowed responsibility                                                                     |
| ------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Domain                   | `example/src/features/*/domain/`                                        | Types and repository contracts. No React, no platform APIs                                 |
| Application, when needed | `example/src/features/*/application/`, `example/src/application/`       | Business operations over domain contracts, never concrete adapters                         |
| Infrastructure           | `example/src/features/*/infrastructure/`                                | API adapters, persistence, repository reconciliation. No React                             |
| Presentation             | `example/src/features/*/presentation/`                                  | Hooks that project repository state, local drafts, and screens composed from ui components |
| Services                 | `example/src/services/`                                                 | Service clients and modules supplied to the app, plain JS or TS; used as given             |
| App components           | `example/src/controls/`, `example/src/features/*/controls/`             | Components only this app needs, with their own stylesheets                                 |
| Composition              | `example/src/app/`, `example/src/main.tsx`, `example/src/vite-env.d.ts` | Service creation, context providers, the session gate, navigation, bootstrap               |
| Design system            | `packages/ui/`, `example/src/design_system/`                            | Visual components, layout, tokens, interaction and accessibility; app branding             |
| Shared domain utilities  | `packages/core/`                                                        | Sessions, failures, diagnostics, store, load-then-follow, undo history                     |
| Localization             | `example/src/l10n/`                                                     | Labels and safe failure-to-text mapping                                                    |

The task flow needs no application layer today: presentation calls the repository contract and
infrastructure owns reconciliation. Add orchestration only when a business rule requires it.

Who may import what:

| Layer          | May import                                                            | External packages                                                                           |
| -------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| core           | core                                                                  | none                                                                                        |
| ui             | ui                                                                    | `react`                                                                                     |
| domain         | core, domain                                                          | none                                                                                        |
| application    | core, domain, application                                             | none                                                                                        |
| infrastructure | core, domain, infrastructure, services                                | none                                                                                        |
| presentation   | core, ui, domain, application, presentation, controls, services, l10n | `react` (`createContext`, hooks and `ReactNode` type only)                                  |
| controls       | ui, controls                                                          | `react`                                                                                     |
| services       | core, services                                                        | none                                                                                        |
| composition    | everything                                                            | `react` (`Fragment`, `StrictMode`, `createContext`, hooks, `ReactNode`), `react-dom/client` |
| design         | ui, design                                                            | none                                                                                        |
| l10n           | core, l10n                                                            | none                                                                                        |

## What the checker enforces

`tool/architecture.json` is the machine-readable policy. `tool/check_boundaries.mjs` parses every
file under the source roots and checks each import, re-export, dynamic import, `require` and
`import()` type. It rejects:

- a file that belongs to no layer, or to more than one;
- a layer importing a layer it may not depend on, including type-only imports;
- one feature importing another;
- an external package that is not allowlisted for the layer;
- reaching into a package past its public entry, by name or by relative path;
- an import that does not resolve, or whose path is computed;
- dependency cycles between files;
- source symlinks, which are rejected and not followed;
- HTML elements, `className`, `style` or `dangerouslySetInnerHTML` outside the ui package, so
  feature code supplies content and never layout values, plus `.css` files in app source roots or
  `<style>` / inline `style=` attributes in `example/index.html` (`packages/ui/styles.css` owns styles);
- an effect that subscribes (`addEventListener`, `subscribe`, `watch`, `observe`, `setInterval`)
  and never returns
  a cleanup;
- platform globals (`window`, `document`, `globalThis`, unbound `self`, `fetch`, storage, `Worker`,
  `BroadcastChannel`, `crypto`, `console` and others) outside infrastructure and composition, checked with
  lexical scope tracking so parameter shadowing cannot mask globals elsewhere in a file;
- React imports beyond hooks and types in presentation across all syntax forms (static, namespace,
  default, dynamic `import()`, `require`, re-exports and `import()` types), so markup cannot be
  built by hand there;
- package manifests that drift from the policy: dependencies, peer dependencies, public entries
  and the workspace list.

These are syntactic, deterministic checks. They are not a security sandbox, and they cannot prove
that business logic sits in the right layer. Review owns business meaning; behaviour tests own
observable correctness. Do not add exemptions to accommodate misplaced code: change the policy
and this document together when deliberately moving a boundary.

`tool/test/check_boundaries.test.mjs` holds the negative fixtures. Each one breaks a single rule
in a minimal tree and asserts that exactly that rule fires.

## Lifecycle rules

**Sessions.** `SessionCoordinator` owns the account boundary. A switch revokes the current handle
synchronously, runs its cleanups in reverse order, and publishes only the latest request. A
failed cleanup leaves the app in a failed state with no account exposed, and the switch can be
retried. A `SessionKey` identifies one activation: signing in to the same account again is a new
session. Keys compare by object identity and expose a string `id` for React keys.

**After every await.** Work that crosses an `await` checks the session before it publishes or
mutates. A response that arrives after an account switch is dropped; a write in flight rejects
with `sessionExpired`.

**The session gate.** `SessionGate` renders the private subtree under a React `key` taken from the
session key. A new session unmounts everything below, including navigation and unsent drafts, so
no state of one account can appear in another.

**Composition.** `ServicesProvider` supplies the coordinator and adapters; tests supply their own.
`SessionScope` creates the concrete repository for a session and closes it when the session ends.
Both it and `StarterRoot` create their objects inside an effect and hold them in state, because
React may mount, unmount and mount again in development and an object created during render
would be closed while still in use.

**External state.** The coordinator and the repository expose `subscribe`/`watch` and a snapshot.
New state lives in a `createStore` and components read slices with `useStoreSelector`; `useOwned` owns per-mount objects and `followAfterLoad` orders a snapshot and its events. The session and task state shown here predate those helpers: components read them with `useSyncExternalStore`. A snapshot is the same object until the state
it describes changes; returning a fresh object each time would re-render without end.

**Writes.** A completion is optimistic and carries an operation id and the server's precondition
token. A second tap while one is in flight shares its outcome and sends nothing. `complete` always
returns a rejected promise on failure rather than throwing synchronously, so callers handle one error
path. A rejected write rolls back. An uncertain outcome (the response was lost) keeps the
operation, makes the form read-only, and offers a retry of the same operation, which the server
treats as idempotent. A list fetched before a write cannot regress the result of that write.

**Diagnostics.** Events carry an operation, an outcome, a failure category and a duration,
nothing else. The serializer copies only those fields, so free text cannot be smuggled in. A
failing sink never interrupts a user operation.

## Requests in flight and a reloaded list

Any screen that sends a request and also reloads its list from the server holds two kinds of
fact: what the server last said, and what was asked and not yet answered. The usual fault is to
keep them as two lists of items, add an item to a "pending" list when a request is sent, and
then meet the same item again in the reloaded list. It is then shown or counted twice, or the
pending copy is never removed, or it is removed for the wrong item. Keep them apart and join them
by key:

```ts
// What the server last said, by id. Only server responses write here.
const confirmed = new Map<string, Item>();
// What was asked and not yet answered, by the id of the item it changes. Only sending a request
// adds an entry, and only that request's own outcome or a server record that settles it removes it.
const requests = new Map<string, Request>();

// What the screen shows is computed from both on every read. It is never stored.
function shown(): readonly ShownItem[] {
  return [...confirmed.values()].map((item) => {
    const request = requests.get(item.id);
    return request
      ? { ...applyRequest(item, request), pending: true }
      : { ...item, pending: false };
  });
}
```

- **One entry per key.** An item appears once in `confirmed`, and a request points at its item by
  the same id. There is no list of pending items: a pending item is a confirmed item that has a
  request. If one item can have several requests, key `requests` by request id and store the item
  id in each.
- **Derive, do not copy.** The shown list, every count and every total are computed from
  `confirmed` and `requests` together. Never add the length of one to the other, and never write
  an optimistic value into `confirmed`. A rollback is then only "delete the request".
- **A reloaded list replaces `confirmed` and nothing else.** It does not clear `requests`. After
  it lands, check each request against the server record with the same id: if the record already
  shows the request's result, the request is over; if it does not, the request stays and is still
  applied on top; if the item is gone, end the request and tell the user.
- **A list can be older than a request.** A list asked for before a request was sent, or before
  it was answered, must not undo it. Compare a revision the server supplies, or count requests and
  refuse membership from a list that started under an earlier count.
- **A response ends its own request and only that one.** Find it by id, not by position and not
  by "the last one sent". Success stores the returned record in `confirmed` and deletes the
  request. A definite refusal deletes the request. A lost response keeps it, so the same operation
  id can be sent again and the server can recognise the repeat.
- **An item created here has no server id yet.** Give the request a client-made key, send it with
  the request, and have the response or the reloaded list say which server id it became. Without
  that the new item cannot be matched and will appear twice.

`SessionTaskRepository` is the worked case: `#confirmed` and `#operations` are the two maps,
`snapshot` computes what is shown, `#merge` is the check after a server record arrives, and
`#mutationGeneration` guards an older list. The group "a reloaded list and a request that is not
yet answered" in `example/test/taskRepository.test.ts` runs each order of arrival; write the same
tests for a new feature before its screen. The example has no create or delete, so the last rule
and "the item is gone" are not exercised there.

## Accessibility baseline

Controls are native buttons and form fields with visible focus. Sizes are in `rem`, so the
interface follows the user's text size. Loading uses a labelled progress element. Errors and
notices appear in live regions that are present before any message, so they are announced
without moving focus. When one page replaces another, `PageSurface` moves focus to the new page's
title if the pressed control went away with the old page; an app that builds pages from
`SplitLayout` must move focus itself. Decorative marks are hidden from assistive technology. The component tests assert roles, names and keyboard operation; they do not replace testing with a
real screen reader.

## React hooks and query caches

The starter uses only React's built-in hooks, with a narrow role for each:

- **`useContext` (dependency injection only):** supplies `ServicesContext`,
  `TaskRepositoryContext` and `NoticeContext`, never reactive domain state.
- **`useEffect` (StrictMode-safe lifecycle and cleanup):** creates and disposes
  `SessionCoordinator`, `SessionTaskRepository` and notice timers. Screens never fetch data inside
  `useEffect`.
- **`useState` (ephemeral UI state and effect-owned instances):** holds in-session routes, unsent
  drafts, notice text and references to objects created in `useEffect`.
- **`useSyncExternalStore` (all server and session state):** subscribes to coordinator and
  repository snapshots, guarded by `session.key` so stale session data is never returned.

The starter does not bundle a query library such as TanStack Query (`useQuery`):

- Keeping `packages/core` and feature `infrastructure` plain TypeScript avoids any dependency on a
  state or query library and lets reconciliation run directly in Node without React or a
  `QueryClient`.
- Optimistic writes, operation IDs, precondition tokens, uncertain-outcome retry locking,
  stale-list protection and post-`await` `session.requireActive()` checks live together in
  `SessionTaskRepository` rather than inside UI mutation callbacks.
- Account switches revoke the `SessionHandle`, tear down `SessionScope` and unmount the subtree
  below `SessionGate`, eliminating global cache leakage between accounts.
- Consuming apps that add a query library for read-heavy endpoints should create a fresh
  `QueryClient` inside the subtree guarded by `example/src/app/SessionGate.tsx` (a local
  composition pattern, not a package export) while keeping session-checked write and idempotency
  invariants in `infrastructure`.
