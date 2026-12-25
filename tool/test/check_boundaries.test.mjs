import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkArchitecture, inspectSource } from '../check_boundaries.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const policy = JSON.parse(readFileSync(join(repo, 'tool', 'architecture.json'), 'utf8'));

/** A minimal tree that satisfies the real policy. Each test breaks exactly one thing. */
const baseline = {
  'package.json': JSON.stringify({ workspaces: ['packages/core', 'packages/ui', 'example'] }),
  'packages/core/package.json': JSON.stringify({
    name: '@react-starter/core',
    exports: { '.': './dist/index.js' },
  }),
  'packages/core/src/index.ts': `export * from './failure.js';\n`,
  'packages/core/src/failure.ts': `export type FailureKind = 'unexpected';\n`,
  'packages/ui/package.json': JSON.stringify({
    name: '@react-starter/ui',
    exports: { '.': './dist/index.js', './styles.css': './styles.css' },
    peerDependencies: { react: '^19.0.0' },
  }),
  'packages/ui/src/index.tsx': `import type { ReactNode } from 'react';\nexport function Box({ children }: { children?: ReactNode }) {\n  return <div className="box" style={{ margin: 0 }}>{children}</div>;\n}\n`,
  'example/src/l10n/strings.ts': `import type { FailureKind } from '@react-starter/core';\nexport const label = (kind: FailureKind) => kind;\n`,
  'example/src/design_system/branding.ts': `export const seed = '#315b54';\n`,
  'example/src/features/tasks/domain/task.ts': `import type { FailureKind } from '@react-starter/core';\nexport type Task = { id: string; failure?: FailureKind };\n`,
  'example/src/features/tasks/infrastructure/api.ts': `import type { Task } from '../domain/task';\nexport const load = async (): Promise<Task[]> => (await fetch('/tasks')).json();\n`,
  'example/src/features/tasks/presentation/Screen.tsx': `import { Box } from '@react-starter/ui';\nimport { useState } from 'react';\nimport type { Task } from '../domain/task';\nimport { label } from '../../../l10n/strings';\nexport function Screen() {\n  const [task] = useState<Task | null>(null);\n  return <Box>{task?.failure ? label(task.failure) : null}</Box>;\n}\n`,
  'example/src/app/App.tsx': `import { StrictMode } from 'react';\nimport { load } from '../features/tasks/infrastructure/api';\nimport { Screen } from '../features/tasks/presentation/Screen';\nimport { seed } from '../design_system/branding';\nexport function App() {\n  void load;\n  void seed;\n  void document.title;\n  return (\n    <StrictMode>\n      <Screen />\n    </StrictMode>\n  );\n}\n`,
};

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tree(changes = {}) {
  const root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  roots.push(root);
  for (const [path, content] of Object.entries({ ...baseline, ...changes })) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const rulesFor = (changes, file) =>
  checkArchitecture({ root: tree(changes), policy })
    .filter((violation) => !file || violation.file === file)
    .map((violation) => violation.rule);

const presentation = 'example/src/features/tasks/presentation/Screen.tsx';
const domain = 'example/src/features/tasks/domain/task.ts';

describe('checkArchitecture', () => {
  it('accepts the baseline tree and the real repository', () => {
    expect(checkArchitecture({ root: tree(), policy })).toEqual([]);
    expect(checkArchitecture({ root: repo, policy })).toEqual([]);
  });

  it('rejects a layer reaching a layer it may not depend on, by any import form', () => {
    const forms = [
      `import { load } from '../infrastructure/api';\nexport const x = load;\n`,
      `import type { load } from '../infrastructure/api';\nexport type X = typeof load;\n`,
      `export { load } from '../infrastructure/api';\n`,
      `export * from '../infrastructure/api';\n`,
      `export const x = () => import('../infrastructure/api');\n`,
      `export type X = import('../infrastructure/api').Missing;\n`,
    ];
    for (const source of forms)
      expect(rulesFor({ [presentation]: source }, presentation), source).toEqual(['layer']);
    expect(
      rulesFor({
        'packages/core/src/failure.ts': `import '@react-starter/ui';\nexport type FailureKind = 'unexpected';\n`,
      }),
    ).toEqual(['layer']);
    expect(
      rulesFor(
        {
          [domain]: `import { Box } from '@react-starter/ui';\nexport type Task = { id: string; box: typeof Box };\n`,
        },
        domain,
      ),
    ).toEqual(['layer']);
  });

  it('rejects external packages that are not allowlisted for the layer', () => {
    expect(
      rulesFor(
        {
          [domain]: `import { useState } from 'react';\nexport type Task = { id: string; s: typeof useState };\n`,
        },
        domain,
      ),
    ).toEqual(['external-package']);
    expect(
      rulesFor(
        {
          [domain]: `const fs = require('node:fs');\nexport type Task = { id: string; fs: typeof fs };\n`,
        },
        domain,
      ),
    ).toEqual(['external-package']);
    expect(rulesFor({ 'packages/ui/src/index.tsx': `export * from 'left-pad';\n` })).toEqual([
      'external-package',
    ]);
    expect(
      rulesFor(
        {
          [presentation]: `import { createRoot } from 'react-dom/client';\nexport const x = createRoot;\n`,
        },
        presentation,
      ),
    ).toEqual(['external-package']);
  });

  it('rejects reaching past a package public entry, by name or by path', () => {
    expect(
      rulesFor(
        {
          [domain]: `import type { FailureKind } from '@react-starter/core/src/failure';\nexport type Task = { id: string; f: FailureKind };\n`,
        },
        domain,
      ),
    ).toEqual(['internal-access']);
    expect(
      rulesFor(
        {
          [domain]: `import type { FailureKind } from '../../../../../packages/core/src/failure';\nexport type Task = { id: string; f: FailureKind };\n`,
        },
        domain,
      ),
    ).toEqual(['cross-package']);
    expect(
      rulesFor({ 'packages/core/src/index.ts': `export * from '@react-starter/core';\n` }),
    ).toEqual(['self-import']);
  });

  it('rejects coupling between features', () => {
    const other = 'example/src/features/billing/domain/invoice.ts';
    expect(
      rulesFor(
        {
          [other]: `import type { Task } from '../../tasks/domain/task';\nexport type Invoice = { task: Task };\n`,
        },
        other,
      ),
    ).toEqual(['cross-feature']);
  });

  it('rejects markup and styling outside the ui package', () => {
    expect(
      rulesFor({ [presentation]: `export const Screen = () => <div>raw</div>;\n` }, presentation),
    ).toEqual(['markup']);
    expect(
      rulesFor(
        {
          [presentation]: `import { Box } from '@react-starter/ui';\nexport const Screen = () => <Box className="x" />;\n`,
        },
        presentation,
      ),
    ).toEqual(['markup']);
    expect(
      rulesFor(
        { 'example/src/app/App.tsx': `export const App = () => <main style={{ margin: 0 }} />;\n` },
        'example/src/app/App.tsx',
      ),
    ).toEqual(['markup', 'markup']);
  });

  it('rejects platform globals outside infrastructure and composition, without false positives on local names', () => {
    expect(
      rulesFor(
        { [presentation]: `export const where = () => window.location.href;\n` },
        presentation,
      ),
    ).toEqual(['platform']);
    expect(
      rulesFor(
        {
          [domain]: `export type Task = { id: string };\nexport const save = () => localStorage.setItem('a', 'b');\n`,
        },
        domain,
      ),
    ).toEqual(['platform']);
    expect(
      rulesFor({
        'packages/core/src/failure.ts': `export type FailureKind = 'unexpected';\nexport const get = () => fetch('/x');\n`,
      }),
    ).toEqual(['platform']);
    // A property or a local binding with the same name is not the global.
    const local = `export type Task = { id: string; document: string };\nexport const read = (history: string[]) => {\n  const location = history.at(-1);\n  const self = { postMessage: () => {} };\n  self.postMessage();\n  return { location, window: 1, text: ({} as { document: string }).document };\n};\n`;
    expect(rulesFor({ [domain]: local }, domain)).toEqual([]);

    // Parameter shadowing in one function must not mask global platform usage elsewhere in the file.
    const shadowed = `export const safe = (document: string) => document;\nexport const leak = () => document.title;\n`;
    expect(rulesFor({ [presentation]: shadowed }, presentation)).toEqual(['platform']);

    expect(rulesFor({ [domain]: `export const log = (x) => console.log(x);\n` }, domain)).toEqual([
      'platform',
    ]);
    // globalThis and unbound self must be rejected.
    expect(
      rulesFor({ [presentation]: `export const g = () => globalThis.document;\n` }, presentation),
    ).toEqual(['platform']);
    expect(
      rulesFor({ [domain]: `export const s = () => self.postMessage('hi');\n` }, domain),
    ).toEqual(['platform']);
  });

  it('requires an effect that subscribes to return its cleanup', () => {
    const control = 'example/src/controls/Panel.tsx';
    const check = (statement, hook = 'useEffect') => {
      const source = `import * as React from 'react';\nimport { ${hook} } from 'react';\nexport const usePanel = (n, s, f) => { ${statement} };\n`;
      return rulesFor({ [control]: source }, control);
    };
    for (const statement of [
      `useEffect(() => { n.addEventListener('x', f); }, [n, f]);`,
      `useEffect(() => { if (s) s.subscribe(f); });`,
      `React.useEffect(() => { s?.watch(f); return; });`,
      `useEffect(function () { s.observe(n); });`,
      `useEffect(() => { setInterval(f, 100); });`,
      `useEffect(() => { s.subscribe(() => { return f(); }); });`,
      `useEffect(() => { if (!n) return undefined; n.addEventListener('x', f); return void 0; });`,
      `useEffect(() => n.addEventListener('x', f), [n, f]);`,
      `useEffect(() => void s.subscribe(f), [s, f]);`,
      `useEffect(() => setInterval(f, 100), [f]);`,
    ])
      expect(check(statement), statement).toEqual(['effect-cleanup']);
    expect(
      check(`useLayoutEffect(() => { n.addEventListener('x', f); });`, 'useLayoutEffect'),
    ).toEqual(['effect-cleanup']);
    for (const statement of [
      `useEffect(() => s.subscribe(f), [s, f]);`,
      `useEffect(() => { if (!n) return; n.addEventListener('x', f); return () => n.removeEventListener('x', f); });`,
      `useEffect(() => { n.focus(); }, [n]);`,
      `useEffect(() => { f(() => s.subscribe(f)); });`,
      `useEffect(() => { f(s.watch('name')); s.observe(3); });`,
      `s.subscribe(f);`,
    ])
      expect(check(statement), statement).toEqual([]);
  });

  it('restricts which React symbols presentation may import across every syntax form', () => {
    expect(
      rulesFor(
        {
          [presentation]: `import { createElement } from 'react';\nexport const Screen = () => createElement('div');\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
    expect(
      rulesFor(
        {
          [presentation]: `import React from 'react';\nexport const Screen = () => React.createElement('div');\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
    expect(
      rulesFor(
        {
          [presentation]: `import * as React from 'react';\nexport const Screen = () => React.createElement('div');\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
    expect(
      rulesFor(
        {
          [presentation]: `export const loadReact = () => import('react');\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
    expect(
      rulesFor(
        {
          [presentation]: `export * from 'react';\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
    expect(
      rulesFor(
        {
          [presentation]: `export type C = import('react').createElement;\n`,
        },
        presentation,
      ),
    ).toEqual(['react-symbol']);
  });

  it('enforces style ownership in packages/ui/styles.css rather than HTML or app sources', () => {
    expect(
      rulesFor({
        'example/index.html': `<!doctype html><html><head><style>body{margin:0}</style></head><body></body></html>`,
      }),
    ).toEqual(['style-ownership']);
    expect(
      rulesFor({
        'example/src/features/tasks/presentation/extra.css': `.x { color: red; }\n`,
      }),
    ).toEqual(['style-ownership']);
  });

  it('rejects files it cannot classify or resolve', () => {
    const stray = 'example/src/misc/helper.ts';
    expect(rulesFor({ [stray]: `export const x = 1;\n` }, stray)).toEqual(['unclassified']);
    const strayMessage = violationsFor({ [stray]: `export const x = 1;\n` }, stray)[0].message;
    for (const layer of ['domain', 'presentation', 'controls', 'services', 'composition'])
      expect(strayMessage).toContain(`\n    ${layer}`);
    expect(strayMessage).toContain('example/src/features/*/domain/');
    expect(strayMessage).toContain('example/src/main.tsx');
    expect(
      rulesFor(
        {
          [domain]: `import { gone } from './missing';\nexport type Task = { id: string; g: typeof gone };\n`,
        },
        domain,
      ),
    ).toEqual(['missing-dependency']);
    expect(
      rulesFor(
        {
          [domain]: `const name = './task';\nexport const lazy = () => import(name);\nexport type Task = { id: string };\n`,
        },
        domain,
      ),
    ).toEqual(['unresolvable-import']);
    expect(rulesFor({ [domain]: `export type Task = {` }, domain)).toEqual(['parse']);
  });

  it('rejects dependency cycles', () => {
    const other = 'example/src/features/tasks/domain/status.ts';
    const violations = checkArchitecture({
      root: tree({
        [domain]: `import type { Status } from './status';\nexport type Task = { id: string; status: Status };\n`,
        [other]: `import type { Task } from './task';\nexport type Status = { of: Task };\n`,
      }),
      policy,
    });
    expect(violations.map((violation) => violation.rule)).toEqual(['cycle']);
    expect(violations[0].message).toContain('status.ts -> ');
  });

  it('rejects source symlinks instead of following them', () => {
    const root = tree();
    symlinkSync(
      join(root, 'packages/core/src/failure.ts'),
      join(root, 'example/src/features/tasks/domain/linked.ts'),
    );
    expect(checkArchitecture({ root, policy }).map((violation) => violation.rule)).toEqual([
      'symlink',
    ]);
  });

  it('rejects manifests that drift from the policy', () => {
    const corePackage = (extra) =>
      JSON.stringify({
        name: '@react-starter/core',
        exports: { '.': './dist/index.js' },
        ...extra,
      });
    expect(
      rulesFor({
        'packages/core/package.json': corePackage({ dependencies: { react: '^19.0.0' } }),
      }),
    ).toEqual(['manifest']);
    expect(
      rulesFor({
        'packages/core/package.json': corePackage({
          exports: { '.': './dist/index.js', './session': './dist/session.js' },
        }),
      }),
    ).toEqual(['manifest']);
    expect(rulesFor({ 'packages/core/package.json': corePackage({ name: 'core' }) })).toEqual([
      'manifest',
    ]);
    expect(
      rulesFor({ 'package.json': JSON.stringify({ workspaces: ['packages/core', 'example'] }) }),
    ).toEqual(['workspaces']);
  });
});

const violationsFor = (changes, file) =>
  checkArchitecture({ root: tree(changes), policy }).filter(
    (violation) => !file || violation.file === file,
  );

describe('services layer and plain JavaScript sources', () => {
  const service = 'example/src/services/inbox-service.js';
  const serviceSource = `const KEY = 'inbox';\nexport function createInboxService() {\n  return { list: async () => JSON.parse(localStorage.getItem(KEY) ?? '[]'), ping: () => fetch('/ping') };\n}\n`;
  const serviceTypes = `import type { FailureKind } from '@react-starter/core';\nexport interface InboxService {\n  list(): Promise<string[]>;\n  failure?: FailureKind;\n}\nexport const VERSION: number;\nexport declare function createInboxService(): InboxService;\n`;
  const supplied = {
    [service]: serviceSource,
    'example/src/services/inbox-service.d.ts': serviceTypes,
  };
  const infrastructure = 'example/src/features/tasks/infrastructure/api.ts';
  const app = 'example/src/app/App.tsx';

  it('accepts a supplied .js service with a .d.ts beside it, used by the layers allowed to', () => {
    expect(
      violationsFor({
        ...supplied,
        'example/src/services/clock.mjs': `export const now = () => Date.now();\n`,
        'example/src/services/adapter.ts': `import { createInboxService } from './inbox-service.js';\nimport { now } from './clock.mjs';\nexport const inbox = () => ({ service: createInboxService(), at: now(), where: location.href });\n`,
        [infrastructure]: `import { createInboxService } from '../../../services/inbox-service.js';\nexport const load = () => createInboxService().list();\n`,
        [presentation]: `import { Box } from '@react-starter/ui';\nimport type { InboxService } from '../../../services/inbox-service.js';\nexport const Screen = ({ service }: { service: InboxService }) => <Box>{String(service.failure)}</Box>;\n`,
        [app]: `import { createInboxService } from '../services/inbox-service.js';\nimport { Screen } from '../features/tasks/presentation/Screen';\nexport const App = () => <Screen service={createInboxService()} />;\n`,
      }),
    ).toEqual([]);
  });

  it('still rejects a service file outside the services folder, and says where it belongs', () => {
    const stray = 'example/src/sim/inbox-service.js';
    const found = violationsFor({
      [stray]: serviceSource,
      'example/src/sim/inbox-service.d.ts': serviceTypes,
      [app]: `import { createInboxService } from '../sim/inbox-service.js';\nexport const App = () => createInboxService();\n`,
    });
    expect(found.map((violation) => [violation.file, violation.rule])).toEqual([
      ['example/src/sim/inbox-service.d.ts', 'unclassified'],
      [stray, 'unclassified'],
    ]);
    for (const violation of found) {
      expect(violation.message).toContain('services');
      expect(violation.message).toContain('example/src/services/');
      expect(violation.message).toContain('example/src/features/*/controls/');
      expect(violation.message).not.toContain('packages/core/src/');
    }
  });

  it('keeps services away from layers that may not use them, and services away from the app', () => {
    expect(
      rulesFor(
        {
          ...supplied,
          [domain]: `import { createInboxService } from '../../../services/inbox-service.js';\nexport type Task = { id: string; s: typeof createInboxService };\n`,
        },
        domain,
      ),
    ).toEqual(['layer']);
    const useCase = 'example/src/features/tasks/application/sync.ts';
    expect(
      rulesFor(
        {
          ...supplied,
          [useCase]: `import { createInboxService } from '../../../services/inbox-service.js';\nexport const sync = () => createInboxService();\n`,
        },
        useCase,
      ),
    ).toEqual(['layer']);
    const control = 'example/src/controls/Inbox.tsx';
    expect(
      rulesFor(
        {
          ...supplied,
          [control]: `import { createInboxService } from '../services/inbox-service.js';\nexport const Inbox = () => <p>{typeof createInboxService}</p>;\n`,
        },
        control,
      ),
    ).toEqual(['layer']);
    for (const [source, expected] of [
      [`import { Box } from '@react-starter/ui';\nexport const box = Box;\n`, 'layer'],
      [
        `import { load } from '../features/tasks/infrastructure/api';\nexport const again = load;\n`,
        'layer',
      ],
      [`export { seed } from '../design_system/branding';\n`, 'layer'],
      [`import { useState } from 'react';\nexport const hook = useState;\n`, 'external-package'],
      [`import leftPad from 'left-pad';\nexport const pad = leftPad;\n`, 'external-package'],
    ]) {
      expect(rulesFor({ [service]: source }, service), source).toEqual([expected]);
    }
    // A service may not render markup, even though plain JavaScript with JSX is read.
    expect(rulesFor({ [service]: `export const view = () => <div />;\n` }, service)).toEqual([
      'markup',
    ]);
  });

  it('applies every rule to .js, .mjs and .d.ts files instead of skipping them', () => {
    const script = 'example/src/features/tasks/domain/legacy.js';
    expect(
      rulesFor({ [script]: `export const save = () => localStorage.setItem('a', 'b');\n` }, script),
    ).toEqual(['platform']);
    const module = 'example/src/features/tasks/domain/legacy.mjs';
    expect(
      rulesFor({ [module]: `export { load } from '../infrastructure/api.ts';\n` }, module),
    ).toEqual(['layer']);
    const types = 'example/src/features/tasks/domain/legacy.d.ts';
    expect(
      rulesFor(
        {
          [types]: `import type { load } from '../infrastructure/api';\nexport const loader: typeof load;\n`,
        },
        types,
      ),
    ).toEqual(['layer']);
    expect(rulesFor({ [service]: `export const = ;\n` }, service)).toEqual(['parse']);
    // TypeScript syntax in a .js file is a parse error, not something read as TypeScript.
    expect(rulesFor({ [service]: `export const a: number = 1;\n` }, service)).toEqual(['parse']);
    // A missing initializer is valid only in a declaration file.
    expect(
      rulesFor(
        { [domain]: `export type Task = { id: string };\nexport const a: number;\n` },
        domain,
      ),
    ).toEqual(['parse']);
  });

  it('reads generic arrow functions in .ts sources and JSX in .tsx sources', () => {
    expect(
      rulesFor(
        {
          [domain]: `export type Task = { id: string };\nexport const same = <T>(value: T) => value;\n`,
        },
        domain,
      ),
    ).toEqual([]);
    expect(
      rulesFor(
        {
          [presentation]: `import { Box } from '@react-starter/ui';\nexport const same = <T,>(value: T) => value;\nexport const Screen = () => <Box>{same('a')}</Box>;\n`,
        },
        presentation,
      ),
    ).toEqual([]);
  });

  it('rejects an import of a file kind it does not check', () => {
    const found = violationsFor(
      {
        'example/src/services/data.json': `{}\n`,
        [service]: `import data from './data.json';\nexport const all = data;\n`,
      },
      service,
    );
    expect(found.map((violation) => violation.rule)).toEqual(['unclassified']);
    expect(found[0].message).toContain('.mjs');
  });
});

describe('controls layer', () => {
  const shared = 'example/src/controls/ThreadRow.tsx';
  const owned = 'example/src/features/tasks/controls/TaskRow.tsx';
  const control = `import type { ReactNode } from 'react';\nimport { Box } from '@react-starter/ui';\nimport './thread-row.css';\nexport function ThreadRow({ title }: { title: ReactNode }) {\n  return (\n    <li className="thread-row" style={{ margin: 0 }}>\n      <Box>{title}</Box>\n    </li>\n  );\n}\n`;
  const controls = {
    [shared]: control,
    'example/src/controls/thread-row.css': `.thread-row { display: grid; }\n`,
    [owned]: `import * as React from 'react';\nimport { ThreadRow } from '../../../controls/ThreadRow';\nimport './task-row.css';\nexport const TaskRow = ({ title }: { title: string }) => (\n  <ThreadRow title={React.createElement('b', null, title)} />\n);\n`,
    'example/src/features/tasks/controls/task-row.css': `.task-row { gap: 4px; }\n`,
  };
  const app = 'example/src/app/App.tsx';

  it('lets app-owned controls render markup, use all of React and own stylesheets', () => {
    expect(
      violationsFor({
        ...controls,
        [presentation]: `import { Box } from '@react-starter/ui';\nimport { ThreadRow } from '../../../controls/ThreadRow';\nimport { TaskRow } from '../controls/TaskRow';\nexport const Screen = () => (\n  <Box>\n    <ThreadRow title="a" />\n    <TaskRow title="b" />\n  </Box>\n);\n`,
        [app]: `import { ThreadRow } from '../controls/ThreadRow';\nimport '../controls/thread-row.css';\nexport const App = () => <ThreadRow title="a" />;\n`,
      }),
    ).toEqual([]);
  });

  it('does not make screens or the app root a place for markup or raw React', () => {
    for (const file of [presentation, app]) {
      expect(
        rulesFor({ ...controls, [file]: `export const Bad = () => <div>raw</div>;\n` }, file),
        file,
      ).toEqual(['markup']);
      expect(
        rulesFor(
          {
            ...controls,
            [file]: `import { ThreadRow } from '${file === app ? '../controls/ThreadRow' : '../../../controls/ThreadRow'}';\nexport const Bad = () => <ThreadRow title="a" className="x" />;\n`,
          },
          file,
        ),
        file,
      ).toEqual(['markup']);
      expect(
        rulesFor(
          {
            ...controls,
            [file]: `import { createElement } from 'react';\nexport const Bad = () => createElement('div');\n`,
          },
          file,
        ),
        file,
      ).toEqual(['react-symbol']);
    }
  });

  it('keeps controls to react, ui and controls, and out of the layers below the screen', () => {
    for (const source of [
      `import type { Task } from '../domain/task';\nexport type Row = Task;\n`,
      `import { load } from '../infrastructure/api';\nexport const row = load;\n`,
      `import { label } from '../../../l10n/strings';\nexport const row = label;\n`,
      `import type { FailureKind } from '@react-starter/core';\nexport type Row = FailureKind;\n`,
      `import { Screen } from '../presentation/Screen';\nexport const row = Screen;\n`,
    ]) {
      expect(rulesFor({ [owned]: source }, owned), source).toEqual(['layer']);
    }
    expect(
      rulesFor(
        {
          [owned]: `import { createRoot } from 'react-dom/client';\nexport const row = createRoot;\n`,
        },
        owned,
      ),
    ).toEqual(['external-package']);
    for (const file of [
      domain,
      'example/src/features/tasks/infrastructure/api.ts',
      'example/src/features/tasks/application/sync.ts',
      'example/src/l10n/strings.ts',
    ]) {
      const source = `import { ThreadRow } from '${file.includes('/features/') ? '../../../controls/ThreadRow' : '../controls/ThreadRow'}';\nexport type Task = { id: string };\nexport const load = ThreadRow;\nexport const label = ThreadRow;\n`;
      expect(rulesFor({ ...controls, [file]: source }, file), file).toEqual(['layer']);
    }
    const billing = 'example/src/features/billing/presentation/Invoice.tsx';
    expect(
      rulesFor(
        {
          ...controls,
          [billing]: `import { TaskRow } from '../../tasks/controls/TaskRow';\nexport const Invoice = TaskRow;\n`,
        },
        billing,
      ),
    ).toEqual(['cross-feature']);
  });

  it('keeps stylesheets inside ui and controls folders', () => {
    for (const sheet of [
      'example/src/app/app.css',
      'example/src/features/tasks/presentation/screen.css',
      'example/src/features/tasks/controls.css',
      'example/src/services/service.css',
      'packages/core/src/core.css',
    ]) {
      const found = violationsFor({ [sheet]: `.x { color: red; }\n` });
      expect(
        found.map((violation) => [violation.file, violation.rule]),
        sheet,
      ).toEqual([[sheet, 'style-ownership']]);
      expect(found[0].message).toContain('example/src/features/*/controls');
    }
    // A stylesheet outside the checked roots cannot be pulled in by path either.
    expect(
      rulesFor(
        {
          'example/loose.css': `.x { color: red; }\n`,
          [shared]: `import '../../loose.css';\nexport const x = 1;\n`,
        },
        shared,
      ),
    ).toEqual(['style-ownership']);
    // A control's stylesheet follows the control's layer rule.
    expect(
      rulesFor(
        {
          ...controls,
          [domain]: `import '../../../controls/thread-row.css';\nexport type Task = { id: string };\n`,
        },
        domain,
      ),
    ).toEqual(['layer']);
    expect(
      rulesFor(
        {
          ...controls,
          'example/src/features/billing/controls/Bill.tsx': `import '../../tasks/controls/task-row.css';\nexport const x = 1;\n`,
        },
        'example/src/features/billing/controls/Bill.tsx',
      ),
    ).toEqual(['cross-feature']);
  });

  it('keeps page-wide globals out of ui and controls, and says what to use instead', () => {
    for (const file of [shared, 'packages/ui/src/index.tsx']) {
      const found = violationsFor(
        {
          [file]: `export const Box = () => null;\nexport const active = () => [document.activeElement, window.innerWidth, navigator.onLine];\n`,
        },
        file,
      );
      expect(found.map((violation) => violation.rule)).toEqual([
        'platform',
        'platform',
        'platform',
      ]);
      const byName = (name) => found.find((v) => v.message.includes(`global "${name}"`)).message;
      expect(byName('document')).toContain('ownerDocument');
      expect(byName('document')).toContain('getRootNode()');
      expect(byName('window')).toContain('ownerDocument.defaultView');
      expect(byName('navigator')).not.toContain('ownerDocument');
    }
    // Layers that render no markup get the plain message.
    const plain = violationsFor({ [domain]: `export const t = () => document.title;\n` }, domain);
    expect(plain.map((violation) => violation.message)).toEqual([
      'domain may not use the platform global "document".',
    ]);
    const viaElement = `export const active = (node: Element) => [node.ownerDocument.activeElement, node.getRootNode()];\n`;
    expect(rulesFor({ [shared]: viaElement }, shared)).toEqual([]);
  });
});

describe('inspectSource', () => {
  it('collects every form of module reference', () => {
    const facts = inspectSource(
      `import a from 'a';\nimport type { B } from 'b';\nexport { c } from 'c';\nexport * from 'd';\nconst e = import('e');\nconst f = require('f');\ntype G = import('g').G;\nimport h = require('h');\n`,
      'x.ts',
    );
    expect(facts.specifiers.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });
});
