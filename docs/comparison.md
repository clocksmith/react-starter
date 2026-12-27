# Why React, and how it compares with plain DOM

The [vanilla-web-starter](https://github.com/clocksmith/vanilla-web-starter) is our
zero-build, zero-dependency alternative. Both are complete application templates, with replaceable
authentication, persistence, transport and recovery; neither includes production authentication or
a database. Choose the runtime for the app rather than mistaking those shared capabilities for a
framework advantage.

## Why React when a coding agent writes the code

- **Type checks before browser execution.** The [shared compiler settings](../tsconfig.base.json)
  enable strict TypeScript, unchecked-index checks, override checks, unused-variable checks and
  more. The gate runs `tsc -b` for all workspaces and a separate no-emit type check for tests.
  Package builds emit declarations from implementation. The vanilla starter instead checks JavaScript
  syntax and the exported names of its optional, handwritten declarations; it does not type-check
  implementation or prove declaration signatures match. Types catch a class of mistakes early, but
  neither a type checker nor a test suite proves program correctness.
- **A familiar component model.** JSX, component props, hooks, keys and context are established
  conventions rather than new APIs to learn. A component declares what to render; React reconciles
  the tree. The vanilla alternative tells an agent exactly which nodes to create or mutate and
  explicitly owns their resources. Familiarity is a plausible React advantage for teams and agents
  already using React, not a measured productivity advantage here.
- **Composition without a bespoke rendering protocol.** Consumers can compose ordinary React
  components with the starter's controls, and pass content and callbacks through them. Use
  `useStoreSelector` for a state slice and `useOwned` for an object that needs cleanup. The documented
  [lifecycle contract](architecture.md#lifecycle-rules) and StrictMode tests protect shipped examples;
  React does not automatically clean up an arbitrary subscription or make every effect safe.
- **A real compiler and test pipeline.** The [Vite configuration](../example/vite.config.ts) uses
  the React plugin with `babel-plugin-react-compiler` enabled. The compiler can optimize
  eligible components without manually memoizing every expression. It is not evidence that React
  is faster. Vitest supports Node and jsdom component tests, and the full gate additionally drives
  the built app in Chromium; vanilla runs its DOM and control tests in Chromium directly.
- **Portable package boundaries.** The two private packages expose built JavaScript and generated
  declaration entries through npm manifests. The
  [independent consumer check](../tool/verify_consumer.mjs) packs them, installs them in a throwaway
  project, type-checks the consumer, renders components to static markup and refuses private
  imports. This is useful for a React or npm-based project. It does not establish SSR hydration,
  production routing or React Native support for these DOM controls.
- **The wider React ecosystem.** A consuming app can adopt compatible third-party components and
  React-based routing, server-rendering or data-fetching tools when needed. They are not included
  in this starter. Vanilla apps can use standard web components and native DOM APIs instead.
  Both approaches have integration and maintenance costs; a React dependency is only worth adding
  for a concrete need.

These are choices about tooling, ownership and interoperability. The measured small-app comparison
below did not establish a working-speed or correctness win for React.

## What is actually in each starter

The React versions below are the exact resolutions in [package-lock.json](../package-lock.json),
not latest-version claims. The package source counts are physical lines (including blank lines and
comments, excluding tests, CSS and build outputs). React counts its own authored TypeScript and
TSX, not the external React implementation. Vanilla counts its own authored JavaScript modules,
including its DOM runtime.

| Source or tool              |  React |
| --------------------------- | -----: |
| Core source lines           |    611 |
| UI source lines             |  1,460 |
| Total package source lines  |  2,071 |
| React                       | 19.3.1 |
| React DOM                   | 19.3.1 |
| TypeScript                  |  7.0.2 |
| Vite                        |  8.3.8 |
| Vite React plugin           |  6.3.0 |
| Vitest                      |  5.1.1 |
| React Compiler Babel plugin |  1.0.0 |

| Pinned vanilla source      | Lines |
| -------------------------- | ----: |
| Core source lines          |   523 |
| DOM source lines           |   886 |
| UI source lines            | 1,096 |
| Total package source lines | 2,505 |

The vanilla counts and architectural facts refer to
[vanilla commit 7587a01001d11cd936758241ceba8b48bc11eeee](https://github.com/clocksmith/vanilla-web-starter/tree/7587a01001d11cd936758241ceba8b48bc11eeee),
not a live checkout during React CI. The React count test reads the live local source and lockfile;
the historical comparison tables are checked against pinned values without contacting GitHub.
Source lines are not shipped bytes, and the React source count does not include framework code.

Both use a machine-readable architecture policy and a boundary checker: classified source roots,
explicit layer dependencies, public module entries, no cross-feature imports or cycles, and
restrictions on platform access and markup ownership. See the
[React checker](../tool/check_boundaries.mjs) and
[pinned vanilla checker](https://github.com/clocksmith/vanilla-web-starter/blob/7587a01001d11cd936758241ceba8b48bc11eeee/tool/check_boundaries.mjs).
React's parser checks imports and React symbol use; vanilla's dependency-free checker inspects
plain module syntax. Neither proves semantic ownership or every cleanup path. Both gate pushes
and pull requests, with Chromium explicitly required in CI.

Vanilla's tradeoffs deserve equal weight. The authored modules run directly in the browser, with
no npm installation, compiler, bundler or external runtime dependency. React has a lockfile and
reproducible installation but still requires maintaining and updating that dependency graph. Vanilla
has an explicit [MIT license](https://github.com/clocksmith/vanilla-web-starter/blob/7587a01001d11cd936758241ceba8b48bc11eeee/LICENSE);
this React starter has no explicit repository license file. Its public visibility does not imply
equivalent reuse permissions.

## How it compares with vanilla

The controlled Stage 2 panel-editor study used earlier starter revisions, vanilla `b4ec520b`
and React `a93843f2`, not the current trees. A fresh Claude Sonnet 5.5 agent took over at each
of three steps without the prior conversation. The hidden gates and survival counts were:

| Historical gate       | Checks or passed chains |
| --------------------- | ----------------------: |
| Build checks          |                      66 |
| First change checks   |                      84 |
| Second change checks  |                      94 |
| Vanilla chains passed |                     4/4 |
| React chains passed   |                     4/4 |

All results below are medians across matched runs, copied from the pinned study receipts. Agent
metrics sum the three steps per surviving app; browser metrics measure the finished app, not this
repository's current example.

| Measure                |   Vanilla |     React |
| ---------------------- | --------: | --------: |
| Output tokens          |    64,226 |    71,654 |
| Total processed tokens | 1,329,492 | 1,815,902 |
| Lines added            |     1,307 |     1,729 |
| Agent working seconds  |     944.0 |     942.6 |
| Agent cost (USD)       |      1.51 |      1.65 |
| JavaScript, gzip bytes |    10,708 |    76,404 |
| JavaScript, raw bytes  |    27,346 |   244,516 |
| Total gzip bytes       |    14,044 |    79,392 |
| Cold ready (ms)        |     143.4 |     199.2 |
| Typing delay p75 (ms)  |      29.8 |      29.5 |
| Typing delay p95 (ms)  |      32.9 |      33.2 |
| JS heap (MB)           |      3.10 |      4.37 |
| Event listeners        |        32 |       246 |
| DOM nodes              |       371 |       344 |

React produced fewer DOM nodes and had similar measured typing delays, working time and pass
rates. Vanilla wrote fewer lines and output tokens, shipped considerably less JavaScript and
was ready sooner. Only the shipped-JavaScript size advantage cleared the primary paired
size/speed/token bars relevant to these statements; cold readiness and output tokens missed
their preset minimums. The separate per-step working-time result for the second change cleared
its bar, but was measured under concurrent load. A small sample is not evidence of equivalence.

The sealed study bundled and minified vanilla using esbuild even though its actual starter has
no build step. The subsequent **unbundled pilot** used the same apps outside the sealed study,
balanced variant ordering, and measured the following:

| Pilot measure         | Vanilla unbundled | React |
| --------------------- | ----------------: | ----: |
| Timing runs           |                12 |    12 |
| Cold ready, median ms |             160.5 | 210.9 |
| Typing p75, median ms |              29.4 |  29.7 |

The pilot server did not compress responses. For size reference, the separately gzipped vanilla
module files were summed offline and compared with the Stage 2 React bundle median:

| Offline gzip size reference | Vanilla unbundled | React (Stage 2) |
| --------------------------- | ----------------: | --------------: |
| JavaScript, median KB       |              32.6 |            76.4 |

More individual requests can matter over a remote network; the pilot ran locally. The
original comparison always timed vanilla first, used one model, one editor task, desktop
Chromium and few runs. The prototype editor is not a representative large application.
The earlier Stage 1 study used another task and older starter revisions: React passed the first
step in all assigned runs while plain JavaScript vanilla passed none, but no React chain
finished all steps. Neither study establishes a general React or vanilla reliability advantage.

[Method, thresholds and starter revisions](https://github.com/clocksmith/gamma/blob/3d2f628a8a3f5b03d7c373d5c538bdc12e09bbf5/projects/ui_default_bench/stage2/RESULT.md) ·
[Every run, means and percentiles](https://github.com/clocksmith/gamma/blob/2703df060206841d786820cbe613f3403002241f/projects/ui_default_bench/stage2/RUN-STATS.md) ·
[Unbundled pilot](https://github.com/clocksmith/gamma/blob/4b19454a27344829a5a9e1be491a31977ed2cd09/projects/ui_default_bench/stage2/pilots/unbundled/README.md) ·
[Earlier study](https://github.com/clocksmith/gamma/blob/218562e48e7626ccd5cd86385a2b9bb93e80913c/projects/ui_default_bench/stage1/RESULT.md)

## Full-sized apps

The Reploid Poolday chat port provides a useful caution. An early direct-DOM build retained nodes
and listeners during repeated conversation switches; the React build did not. A later direct-DOM
build also stopped growing during the test and held fewer listeners. The application commits differ in
more than rendering libraries, so this is a concrete regression and repair, not a controlled
framework verdict.

[Poolday case study](https://github.com/clocksmith/gamma/blob/4b19454a27344829a5a9e1be491a31977ed2cd09/projects/ui_default_bench/case_study_reploid/README.md)

No controlled full-sized-app comparison is established by these results. A useful next experiment
would give fresh agents an existing multi-screen app on each starter, ask them to fix matched
regressions, and measure verified success, code changes, maintenance cost, responsiveness and
retained resources.

My recommendation: use React when strict TypeScript, existing React code and conventional
component/package interoperability are material to the product. Use vanilla when dependency-free
delivery, direct browser execution and a small shipped footprint matter more. Neither is a
substitute for sound session ownership, explicit adapter boundaries and behavioral tests.
