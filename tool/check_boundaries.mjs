// Deterministic architecture checks, driven by tool/architecture.json.
//
// It parses every source file and checks each import, re-export, dynamic import, require and
// import type against the ownership policy. These are syntactic checks. They are not a security
// sandbox and they cannot prove that business logic sits in the right layer: review still owns
// meaning, and behaviour tests own observable correctness.
import { parse } from '@babel/parser';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const posix = (path) => path.split(sep).join('/');

/** Turns a layer path pattern such as "^example/src/features/[^/]+/domain/" into a readable path. */
const readablePath = (pattern) =>
  pattern.replace(/^\^/, '').replace(/\$$/, '').replaceAll('[^/]+', '*').replaceAll('\\.', '.');

/** A style root is a folder path; "*" stands for exactly one folder name. */
function styleRootMatcher(styleRoots) {
  const patterns = styleRoots.map((styleRoot) => {
    const body = styleRoot
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]+');
    return new RegExp(`^${body}/`);
  });
  return (file) => patterns.some((pattern) => pattern.test(file));
}

function listSourceFiles(
  root,
  sourceRoot,
  extensions,
  violations,
  styleRoots = [],
  styleFiles = [],
) {
  const files = [];
  const ownsStyles = styleRootMatcher(styleRoots);
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = posix(relative(root, full));
      const info = lstatSync(full);
      if (info.isSymbolicLink()) {
        violations.push({
          file: rel,
          rule: 'symlink',
          message: 'Source symlinks are rejected, not followed.',
        });
      } else if (info.isDirectory()) {
        walk(full);
      } else if (name.endsWith('.css')) {
        if (ownsStyles(rel)) styleFiles.push(rel);
        else
          violations.push({
            file: rel,
            rule: 'style-ownership',
            message: `A stylesheet may live only under: ${styleRoots.join(', ')}. Shared styles belong in packages/ui; styles for an app-owned control sit beside it in a controls folder.`,
          });
      } else if (extensions.some((extension) => name.endsWith(extension))) {
        files.push(rel);
      }
    }
  };
  const start = join(root, sourceRoot);
  if (existsSync(start)) walk(start);
  else
    violations.push({
      file: sourceRoot,
      rule: 'missing-root',
      message: 'Declared source root does not exist.',
    });
  return files;
}

function layerOf(file, policy) {
  const matches = Object.entries(policy.layers)
    .filter(([, layer]) => layer.paths.some((pattern) => new RegExp(pattern).test(file)))
    .map(([name]) => name);
  return matches.length === 1 ? matches[0] : matches.length === 0 ? null : matches;
}

const SKIP_AST_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

const literal = (node) =>
  node?.type === 'StringLiteral'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

function qualifierRootName(node) {
  let cur = node;
  while (cur?.type === 'TSQualifiedName') cur = cur.left;
  return cur?.type === 'Identifier' ? cur.name : null;
}

function bindPatternNames(pattern, out) {
  if (!pattern || typeof pattern !== 'object') return;
  switch (pattern.type) {
    case 'Identifier':
      out.add(pattern.name);
      return;
    case 'RestElement':
      bindPatternNames(pattern.argument, out);
      return;
    case 'AssignmentPattern':
      bindPatternNames(pattern.left, out);
      return;
    case 'ArrayPattern':
      for (const item of pattern.elements ?? []) bindPatternNames(item, out);
      return;
    case 'ObjectPattern':
      for (const prop of pattern.properties ?? []) {
        if (prop.type === 'RestElement') bindPatternNames(prop.argument, out);
        else if (prop.type === 'ObjectProperty') bindPatternNames(prop.value, out);
      }
      return;
    case 'TSParameterProperty':
      bindPatternNames(pattern.parameter, out);
      return;
  }
}

function hoistFunctionDeclsAndVars(node, out) {
  if (!node || typeof node !== 'object') return;
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ClassMethod' ||
    node.type === 'ObjectMethod'
  ) {
    if (node.type === 'FunctionDeclaration' && node.id) out.add(node.id.name);
    return;
  }
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const decl of node.declarations) bindPatternNames(decl.id, out);
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (SKIP_AST_KEYS.has(k)) continue;
    if (Array.isArray(v)) for (const c of v) hoistFunctionDeclsAndVars(c, out);
    else if (v && typeof v === 'object' && typeof v.type === 'string')
      hoistFunctionDeclsAndVars(v, out);
  }
}

function collectBlockDeclarations(statements, out) {
  for (const stmt of statements ?? []) {
    if (!stmt || typeof stmt !== 'object') continue;
    if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
      for (const decl of stmt.declarations) bindPatternNames(decl.id, out);
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      out.add(stmt.id.name);
    } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      out.add(stmt.id.name);
    } else if (stmt.type === 'ImportDeclaration') {
      for (const spec of stmt.specifiers) out.add(spec.local.name);
    } else if (stmt.type === 'TSImportEqualsDeclaration' && stmt.id) {
      out.add(stmt.id.name);
    } else if (
      (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') &&
      stmt.declaration
    ) {
      collectBlockDeclarations([stmt.declaration], out);
    } else if (stmt.type === 'SwitchCase') {
      collectBlockDeclarations(stmt.consequent, out);
    }
  }
}

const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']);
const SUBSCRIBING_CALLS = new Set([
  'addEventListener',
  'subscribe',
  'watch',
  'observe',
  'setInterval',
]);
/** Of those, the calls whose own result cannot stop them. */
const NO_CLEANUP_RESULT = new Set(['addEventListener', 'observe', 'setInterval']);
const calledName = (callee) =>
  callee?.type === 'Identifier'
    ? callee.name
    : /^(?:Optional)?MemberExpression$/.test(callee?.type) && !callee.computed
      ? callee.property.name
      : null;

/** The name of a subscribing call. `form.watch('name')`, with only plain values, reads a field. */
function subscribingCall(node) {
  if (node?.type !== 'CallExpression' && node?.type !== 'OptionalCallExpression') return null;
  const name = calledName(node.callee);
  const readsValue = node.arguments.every((argument) => /^\w+Literal$/.test(argument.type));
  return SUBSCRIBING_CALLS.has(name) && !readsValue ? name : null;
}

const isNoValue = (node) =>
  !node ||
  (node.type === 'Identifier' && node.name === 'undefined') ||
  (node.type === 'UnaryExpression' && node.operator === 'void');

/**
 * The subscribing call in an effect that never returns a cleanup, or null. It reads an effect
 * function written in place, not functions nested inside it, and asks only that some value is
 * returned: a branch without a cleanup, or a cleanup that stops nothing, is left to review.
 */
function uncleanedSubscription(effect) {
  if (!/^(?:Arrow)?Function(?:Expression)?$/.test(effect?.type)) return null;
  if (effect.body.type !== 'BlockStatement') {
    const voided = isNoValue(effect.body);
    const name = subscribingCall(voided ? effect.body.argument : effect.body);
    return voided || NO_CLEANUP_RESULT.has(name) ? name : null;
  }
  let subscribes = null;
  let returnsValue = false;
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (/Function|^ObjectMethod$|^Class/.test(node.type)) return;
    if (node.type === 'ReturnStatement' && !isNoValue(node.argument)) returnsValue = true;
    subscribes ??= subscribingCall(node);
    for (const [key, value] of Object.entries(node)) {
      if (SKIP_AST_KEYS.has(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child === 'object') visit(child);
      }
    }
  };
  visit(effect.body);
  return returnsValue ? null : subscribes;
}

function isDeclaredInScopes(name, scopes) {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    if (scopes[i].has(name)) return true;
  }
  return false;
}

/**
 * Parses TypeScript (.ts), TypeScript with JSX (.tsx), declaration files (.d.ts) and plain
 * JavaScript (.js, .mjs). A .tsx file is read as JSX from the start. For the others JSX is tried
 * only as a second attempt, because the JSX grammar rejects valid TypeScript such as the generic
 * arrow function `<T>(value: T) => value`.
 */
function parseSource(code, file) {
  const language = /\.d\.[cm]?ts$/.test(file)
    ? [['typescript', { dts: true }]]
    : /\.[cm]?js$/.test(file)
      ? []
      : ['typescript'];
  const attempt = (plugins) =>
    parse(code, { sourceType: 'module', sourceFilename: file, plugins, errorRecovery: false });
  if (/\.[jt]sx$/.test(file)) return attempt([...language, 'jsx']);
  try {
    return attempt(language);
  } catch (error) {
    try {
      return attempt([...language, 'jsx']);
    } catch {
      throw error;
    }
  }
}

/** Everything the policy cares about in one file. */
export function inspectSource(code, file) {
  const ast = parseSource(code, file);
  const specifiers = [];
  const moduleReferences = [];
  const unresolvable = [];
  const intrinsicElements = [];
  const markupAttributes = [];
  const unboundIdentifiers = [];
  const uncleanedEffects = [];
  const scopes = [];

  const recordModule = (specifier, kind, names = [], hasWildcardOrDefault = false) => {
    specifiers.push(specifier);
    moduleReferences.push({ specifier, kind, names, hasWildcardOrDefault });
  };

  function walkNode(node, parent = null, key = null) {
    if (!node || typeof node.type !== 'string') return;

    let pushedScope = false;
    const pushScope = (names) => {
      scopes.push(names);
      pushedScope = true;
    };

    switch (node.type) {
      case 'Program': {
        const names = new Set();
        collectBlockDeclarations(node.body, names);
        for (const stmt of node.body) hoistFunctionDeclsAndVars(stmt, names);
        pushScope(names);
        break;
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ClassMethod':
      case 'ObjectMethod': {
        const names = new Set();
        if (
          (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
          node.id
        ) {
          names.add(node.id.name);
        }
        for (const p of node.params ?? []) bindPatternNames(p, names);
        if (node.body?.type === 'BlockStatement') {
          collectBlockDeclarations(node.body.body, names);
          hoistFunctionDeclsAndVars(node.body, names);
        }
        pushScope(names);
        break;
      }
      case 'BlockStatement': {
        const isFnBody =
          parent &&
          [
            'FunctionDeclaration',
            'FunctionExpression',
            'ArrowFunctionExpression',
            'ClassMethod',
            'ObjectMethod',
          ].includes(parent.type) &&
          key === 'body';
        if (!isFnBody) {
          const names = new Set();
          collectBlockDeclarations(node.body, names);
          pushScope(names);
        }
        break;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const declNode = node.type === 'ForStatement' ? node.init : node.left;
        if (declNode?.type === 'VariableDeclaration' && declNode.kind !== 'var') {
          const names = new Set();
          for (const d of declNode.declarations) bindPatternNames(d.id, names);
          pushScope(names);
        }
        break;
      }
      case 'CatchClause': {
        if (node.param) {
          const names = new Set();
          bindPatternNames(node.param, names);
          pushScope(names);
        }
        break;
      }
      case 'SwitchStatement': {
        const names = new Set();
        collectBlockDeclarations(node.cases, names);
        pushScope(names);
        break;
      }
      case 'ClassExpression': {
        if (node.id) pushScope(new Set([node.id.name]));
        break;
      }
      case 'ImportDeclaration': {
        const names = [];
        let hasWildcardOrDefault = node.specifiers.length === 0;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            names.push(specifier.imported.name ?? specifier.imported.value);
          } else {
            hasWildcardOrDefault = true;
          }
        }
        recordModule(node.source.value, 'import', names, hasWildcardOrDefault);
        break;
      }
      case 'ExportNamedDeclaration':
        if (node.source) {
          const names = [];
          let hasWildcardOrDefault = false;
          for (const spec of node.specifiers ?? []) {
            if (spec.type === 'ExportNamespaceSpecifier') hasWildcardOrDefault = true;
            else if (spec.local) names.push(spec.local.name ?? spec.local.value);
          }
          recordModule(node.source.value, 'export-named', names, hasWildcardOrDefault);
        }
        break;
      case 'ExportAllDeclaration':
        if (node.source) recordModule(node.source.value, 'export-all', [], true);
        break;
      case 'TSImportType': {
        const value =
          literal(node.source) ?? literal(node.argument) ?? literal(node.argument?.literal);
        if (value === null) unresolvable.push('import type');
        else {
          const rootName = qualifierRootName(node.qualifier);
          recordModule(value, 'import-type', rootName ? [rootName] : [], !rootName);
        }
        break;
      }
      case 'TSImportEqualsDeclaration':
        if (node.moduleReference?.type === 'TSExternalModuleReference') {
          recordModule(node.moduleReference.expression.value, 'require', [], true);
        }
        break;
      case 'ImportExpression': {
        const value = literal(node.source);
        if (value === null) unresolvable.push('dynamic import');
        else recordModule(value, 'dynamic-import', [], true);
        break;
      }
      case 'CallExpression': {
        if (EFFECT_HOOKS.has(calledName(node.callee))) {
          const name = uncleanedSubscription(node.arguments[0]);
          if (name) uncleanedEffects.push(name);
        }
        const isImport = node.callee.type === 'Import';
        const isRequire = node.callee.type === 'Identifier' && node.callee.name === 'require';
        if (isImport || isRequire) {
          const value = literal(node.arguments[0]);
          if (value === null) unresolvable.push(isImport ? 'dynamic import' : 'require');
          else recordModule(value, isImport ? 'dynamic-import' : 'require', [], true);
        }
        break;
      }
      case 'JSXOpeningElement':
        if (node.name.type === 'JSXIdentifier' && /^[a-z]/.test(node.name.name)) {
          intrinsicElements.push(node.name.name);
        }
        break;
      case 'JSXAttribute':
        if (node.name.type === 'JSXIdentifier') markupAttributes.push(node.name.name);
        break;
      case 'Identifier': {
        const isMemberProperty =
          (parent?.type === 'MemberExpression' || parent?.type === 'OptionalMemberExpression') &&
          key === 'property' &&
          !parent.computed;
        const isKey =
          key === 'key' &&
          !parent?.computed &&
          [
            'ObjectProperty',
            'ObjectMethod',
            'ClassProperty',
            'ClassPrivateProperty',
            'ClassAccessorProperty',
            'ClassMethod',
            'TSPropertySignature',
            'TSMethodSignature',
            'TSEnumMember',
          ].includes(parent?.type);
        const isTypeName = [
          'TSQualifiedName',
          'TSTypeReference',
          'TSExpressionWithTypeArguments',
          'TSTypeParameter',
          'TSTypeAliasDeclaration',
          'TSInterfaceDeclaration',
          'TSEnumDeclaration',
          'TSModuleDeclaration',
          'TSImportEqualsDeclaration',
        ].includes(parent?.type);
        const isTsTypeParam =
          parent?.type === 'TSFunctionType' ||
          parent?.type === 'TSConstructorType' ||
          parent?.type === 'TSIndexSignature';
        const isLabel = ['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(
          parent?.type,
        );
        const isImportSpecifier = parent?.type?.startsWith('Import');
        const isExportSpecifier =
          parent?.type === 'ExportSpecifier' || parent?.type === 'ExportNamespaceSpecifier';
        const isBinding =
          (parent?.type === 'VariableDeclarator' && key === 'id') ||
          (parent?.type === 'CatchClause' && key === 'param') ||
          (parent?.type === 'ClassDeclaration' && key === 'id') ||
          (parent?.type === 'ClassExpression' && key === 'id') ||
          ((parent?.type === 'FunctionDeclaration' || parent?.type === 'FunctionExpression') &&
            (key === 'id' || key === 'params')) ||
          (parent?.type === 'ArrowFunctionExpression' && key === 'params');
        if (
          !isMemberProperty &&
          !isKey &&
          !isTypeName &&
          !isTsTypeParam &&
          !isLabel &&
          !isImportSpecifier &&
          !isExportSpecifier &&
          !isBinding &&
          !isDeclaredInScopes(node.name, scopes)
        ) {
          unboundIdentifiers.push(node.name);
        }
        break;
      }
    }

    for (const [childKey, value] of Object.entries(node)) {
      if (SKIP_AST_KEYS.has(childKey)) continue;
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child === 'object' && typeof child.type === 'string') {
            walkNode(child, node, childKey);
          }
        }
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        walkNode(value, node, childKey);
      }
    }

    if (pushedScope) scopes.pop();
  }

  walkNode(ast.program);
  return {
    specifiers,
    moduleReferences,
    unresolvable,
    intrinsicElements,
    markupAttributes,
    unboundIdentifiers,
    uncleanedEffects,
  };
}

function resolveRelative(root, fromFile, specifier, extensions) {
  const base = posix(relative(root, resolve(root, dirname(fromFile), specifier)));
  const withoutJs = base.replace(/\.jsx?$/, '');
  const candidates = [
    base,
    ...extensions.map((e) => withoutJs + e),
    ...extensions.map((e) => `${base}/index${e}`),
  ];
  for (const candidate of candidates) {
    const full = join(root, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  return null;
}

function workspaceOf(file, policy) {
  return (
    policy.workspaces.find((workspace) => file === workspace || file.startsWith(`${workspace}/`)) ??
    null
  );
}

const featureOf = (file) => /\/features\/([^/]+)\//.exec(file)?.[1] ?? null;

function checkManifests(root, policy, violations) {
  const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const rootManifest = readJson('package.json');
  const declared = [...(rootManifest.workspaces ?? [])].sort();
  if (JSON.stringify(declared) !== JSON.stringify([...policy.workspaces].sort())) {
    violations.push({
      file: 'package.json',
      rule: 'workspaces',
      message: `Workspace list ${JSON.stringify(declared)} does not match the checked roots ${JSON.stringify(policy.workspaces)}.`,
    });
  }
  for (const [name, spec] of Object.entries(policy.workspacePackages)) {
    const path = `${spec.root}/package.json`;
    const manifest = readJson(path);
    const same = (actual, expected) =>
      JSON.stringify(Object.keys(actual ?? {}).sort()) === JSON.stringify([...expected].sort());
    if (manifest.name !== name)
      violations.push({ file: path, rule: 'manifest', message: `Expected package name ${name}.` });
    if (!same(manifest.dependencies, spec.dependencies)) {
      violations.push({
        file: path,
        rule: 'manifest',
        message: `Runtime dependencies must be exactly ${JSON.stringify(spec.dependencies)}.`,
      });
    }
    if (!same(manifest.peerDependencies, spec.peerDependencies)) {
      violations.push({
        file: path,
        rule: 'manifest',
        message: `Peer dependencies must be exactly ${JSON.stringify(spec.peerDependencies)}.`,
      });
    }
    if (!same(manifest.exports, spec.entries)) {
      violations.push({
        file: path,
        rule: 'manifest',
        message: `Public entries must be exactly ${JSON.stringify(spec.entries)}; internal files stay unreachable.`,
      });
    }
  }
}

function findCycle(graph) {
  const state = new Map();
  const stack = [];
  const visit = (file) => {
    state.set(file, 'open');
    stack.push(file);
    for (const next of graph.get(file) ?? []) {
      if (state.get(next) === 'open') return [...stack.slice(stack.indexOf(next)), next];
      if (!state.has(next)) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(file, 'done');
    return null;
  };
  for (const file of [...graph.keys()].sort()) {
    if (!state.has(file)) {
      const cycle = visit(file);
      if (cycle) return cycle;
    }
  }
  return null;
}

/** The layers a file under the same source root could belong to, one per line. */
function describeLayers(file, policy) {
  const sourceRoot = policy.sourceRoots.find((candidate) => file.startsWith(`${candidate}/`));
  const rows = Object.entries(policy.layers)
    .map(([name, layer]) => ({
      name,
      paths: layer.paths.map(readablePath).filter((path) => path.startsWith(`${sourceRoot}/`)),
      description: layer.description ?? '',
    }))
    .filter((row) => row.paths.length > 0);
  const width = Math.max(...rows.map((row) => row.name.length));
  return rows
    .map(
      (row) =>
        `    ${row.name.padEnd(width)}  ${row.paths.join(' or ')}${row.description ? `  (${row.description})` : ''}`,
    )
    .join('\n');
}

/** What to do instead when a layer that renders markup reaches for a page-wide global. */
function platformHint(name, layer) {
  if (!layer.markup) return '';
  if (name === 'document')
    return ' Reach the document through an element you already hold (a ref or an event target): `element.ownerDocument`, or `element.getRootNode()` when shadow roots matter.';
  if (name === 'window' || name === 'globalThis' || name === 'self')
    return ' Reach the window through an element you already hold (a ref or an event target): `element.ownerDocument.defaultView`.';
  return '';
}

/** Returns every violation of `policy` under `root`. An empty list means the tree conforms. */
export function checkArchitecture({ root, policy }) {
  const violations = [];
  const styleRoots = policy.styleRoots ?? [];
  const styleFiles = [];
  const files = policy.sourceRoots.flatMap((sourceRoot) =>
    listSourceFiles(root, sourceRoot, policy.extensions, violations, styleRoots, styleFiles),
  );
  const fileSet = new Set(files);
  const styleSet = new Set(styleFiles);
  const graph = new Map();
  const report = (file, rule, message) => violations.push({ file, rule, message });

  if (policy.htmlEntry) {
    const htmlPath = join(root, policy.htmlEntry);
    if (existsSync(htmlPath)) {
      const html = readFileSync(htmlPath, 'utf8');
      if (/<style\b/i.test(html) || /\sstyle\s*=/i.test(html)) {
        report(
          policy.htmlEntry,
          'style-ownership',
          'HTML entry must not embed <style> blocks or inline style attributes; place reset and tokens in packages/ui/styles.css.',
        );
      }
    }
  }

  checkManifests(root, policy, violations);

  for (const file of files) {
    const layerName = layerOf(file, policy);
    if (layerName === null) {
      report(
        file,
        'unclassified',
        `File is under a checked root but belongs to no layer. Move it into the folder of the layer that fits:\n${describeLayers(file, policy)}`,
      );
      continue;
    }
    if (Array.isArray(layerName)) {
      report(file, 'unclassified', `File matches more than one layer: ${layerName.join(', ')}.`);
      continue;
    }
    const layer = policy.layers[layerName];
    let facts;
    try {
      facts = inspectSource(readFileSync(join(root, file), 'utf8'), file);
    } catch (error) {
      report(file, 'parse', `Could not parse: ${error.message}`);
      continue;
    }
    const edges = new Set();
    graph.set(file, edges);

    for (const kind of facts.unresolvable) {
      report(file, 'unresolvable-import', `A ${kind} with a computed path cannot be checked.`);
    }

    for (const name of new Set(facts.uncleanedEffects)) {
      report(
        file,
        'effect-cleanup',
        `An effect calls "${name}" and returns no cleanup. Return the function that stops it.`,
      );
    }

    for (const ref of facts.moduleReferences) {
      const { specifier, kind, names, hasWildcardOrDefault } = ref;
      if (specifier.startsWith('.')) {
        const target = resolveRelative(root, file, specifier, policy.extensions);
        if (target === null) {
          report(
            file,
            'missing-dependency',
            `Relative import "${specifier}" does not resolve to a file.`,
          );
          continue;
        }
        if (workspaceOf(target, policy) !== workspaceOf(file, policy)) {
          report(
            file,
            'cross-package',
            `"${specifier}" reaches into another package by path. Import its public name instead.`,
          );
          continue;
        }
        const isStyle = target.endsWith('.css');
        if (isStyle && !styleSet.has(target)) {
          report(
            file,
            'style-ownership',
            `"${specifier}" resolves to ${target}. A stylesheet may live only under: ${styleRoots.join(', ')}.`,
          );
          continue;
        }
        if (!isStyle && !fileSet.has(target)) {
          report(
            file,
            'unclassified',
            `"${specifier}" resolves to ${target}, which is not a checked source file. Checked files end in ${policy.extensions.join(', ')} and live under ${policy.sourceRoots.join(', ')}.`,
          );
          continue;
        }
        if (!isStyle) edges.add(target);
        const targetLayer = layerOf(target, policy);
        if (typeof targetLayer !== 'string') continue; // reported for that file itself
        if (!layer.dependsOn.includes(targetLayer)) {
          report(file, 'layer', `${layerName} may not depend on ${targetLayer} ("${specifier}").`);
        }
        const from = featureOf(file);
        const to = featureOf(target);
        if (from && to && from !== to) {
          report(
            file,
            'cross-feature',
            `Feature "${from}" may not import feature "${to}" ("${specifier}").`,
          );
        }
        continue;
      }
      const owner = Object.entries(policy.workspacePackages).find(
        ([name]) => specifier === name || specifier.startsWith(`${name}/`),
      );
      if (owner) {
        const [name, spec] = owner;
        const entry = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
        if (!spec.entries.includes(entry)) {
          report(file, 'internal-access', `"${specifier}" is not a public entry of ${name}.`);
        }
        if (workspaceOf(file, policy) === spec.root) {
          report(file, 'self-import', `${name} must import its own files by relative path.`);
        } else if (!layer.dependsOn.includes(spec.layer)) {
          report(file, 'layer', `${layerName} may not depend on ${spec.layer} ("${specifier}").`);
        }
        continue;
      }
      if (!layer.packages.includes(specifier)) {
        report(
          file,
          'external-package',
          `${layerName} may not import "${specifier}". Allowed: ${JSON.stringify(layer.packages)}.`,
        );
      } else if (specifier === 'react' && layer.reactSymbols) {
        if (hasWildcardOrDefault) {
          report(
            file,
            'react-symbol',
            `${layerName} may not use "${kind}" on react; named imports must be drawn from ${layer.reactSymbols.join(', ')}.`,
          );
        }
        for (const symbol of names) {
          if (!layer.reactSymbols.includes(symbol)) {
            report(
              file,
              'react-symbol',
              `${layerName} may not import "${symbol}" from react. Allowed: ${layer.reactSymbols.join(', ')}.`,
            );
          }
        }
      }
    }

    if (!layer.markup) {
      for (const element of new Set(facts.intrinsicElements)) {
        report(
          file,
          'markup',
          `${layerName} may not render <${element}>. Compose ui components instead.`,
        );
      }
      for (const attribute of new Set(facts.markupAttributes)) {
        if (policy.markupAttributes.includes(attribute)) {
          report(
            file,
            'markup',
            `${layerName} may not set "${attribute}". Layout and styling belong to the ui package.`,
          );
        }
      }
    }

    if (!layer.platform) {
      for (const name of new Set(facts.unboundIdentifiers)) {
        if (policy.platformGlobals.includes(name)) {
          report(
            file,
            'platform',
            `${layerName} may not use the platform global "${name}".${platformHint(name, layer)}`,
          );
        }
      }
    }
  }

  const cycle = findCycle(graph);
  if (cycle) report(cycle[0], 'cycle', `Dependency cycle: ${cycle.join(' -> ')}`);

  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const policy = JSON.parse(readFileSync(join(root, 'tool', 'architecture.json'), 'utf8'));
  const violations = checkArchitecture({ root, policy });
  if (violations.length === 0) {
    console.log('Architecture boundaries hold.');
  } else {
    for (const violation of violations)
      console.error(`${violation.file}: [${violation.rule}] ${violation.message}`);
    console.error(
      `\n${violations.length} boundary violation(s). Fix the code; do not add exemptions.`,
    );
    process.exit(1);
  }
}
