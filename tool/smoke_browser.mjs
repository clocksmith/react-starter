// Browser smoke check for the built app in example/dist/web. It knows nothing about any one app.
//
// For a phone (390x844) and a desktop (1440x900) viewport it:
//   1. loads the built app from a local static server, with storage cleared,
//   2. fails on console errors, uncaught exceptions, failed requests, HTTP errors and any request
//      that leaves the local server,
//   3. fails when the page is wider than the viewport (horizontal overflow),
//   4. presses Tab and fails when focus does not move, gets stuck on one element, or never
//      reaches a visible focusable element,
//   5. then loads the app again and calls the function example/test/smoke.mjs exports, so steps
//      that belong to one app live with that app. That function must operate the app (click,
//      press or type at least once); a missing file or steps that only look at the page fail.
//
// App steps: example/test/smoke.mjs
//
//   export default async function smoke(page, { viewport }) { ... }
//
// `viewport` is { name, width, height, mobile }. `page` is a small driver:
//
//   await page.evaluate(fn, ...args)      Run a function (or an expression string) in the page and
//                                         return its JSON-serialisable result. Promises are awaited.
//   await page.waitFor(condition, opts)   Poll until a function (or expression string) run in the
//                                         page returns something truthy. opts: { label, timeout,
//                                         args }. On timeout the error shows the visible text.
//   await page.click(target)              Scroll the element into view and click it with the mouse.
//   await page.focus(target)              Give the element keyboard focus.
//   await page.press(key)                 Press a key on the focused element: 'Tab', 'Shift+Tab',
//                                         'Enter', 'Space', 'Escape', 'ArrowDown', 'a', 'Control+a'.
//   await page.type(text)                 Type text into the focused field.
//   await page.text()                     The text a person can see on the page.
//   await page.expectNoOverflow(label)    Fail if the page is wider than the viewport right now.
//   await page.reload()                   Load the app again, keeping its stored data.
//
// A `target` is { role, name } or a CSS selector string. `role` is the accessible role ('button',
// 'link', 'textbox', 'checkbox', 'heading', ...). `name` is the accessible name: a string matches
// the whole name, a RegExp tests it, and { role, name, exact: false } matches part of it. click and
// focus wait (up to 8 s, or { timeout }) for a visible match and use the first one.
//
// Throw from the function to fail the check. Errors the page reports while the function runs are
// collected and fail the check afterwards, as in step 2.
//
// Which browser: Playwright's Chromium when a `playwright` or `playwright-core` package resolves
// or one sits in Playwright's cache folder, then CHROME_BIN, then an installed Chrome or Chromium.
// With no browser the check is skipped with one "SKIPPED:" line and exit code 0, unless
// CHROME_REQUIRED=1 makes that a failure (CI sets it). SMOKE_OPTIONAL=1 always allows the skip.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const DIST_DIR = join(REPO_ROOT, 'example', 'dist', 'web');
const APP_SMOKE_FILE = join(REPO_ROOT, 'example', 'test', 'smoke.mjs');

export const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'desktop', width: 1440, height: 900, mobile: false },
];

const DEFAULT_TIMEOUT_MS = 8000;
/** Tab is pressed at most this many times per viewport, however many fields a page has. */
const MAX_TAB_STOPS = 40;

// ---------------------------------------------------------------------------------------------
// Finding a browser

const BROWSER_BINARIES = [
  'Chromium',
  'Google Chrome for Testing',
  'chrome',
  'chrome.exe',
  'chrome-headless-shell',
  'headless_shell',
];

/** Looks inside one Playwright browser folder, for example chromium-1208/. */
function executableInPlaywrightFolder(folder) {
  const list = (dir) => {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  };
  for (const sub of list(folder)) {
    const subDir = join(folder, sub);
    for (const binary of BROWSER_BINARIES) {
      const direct = join(subDir, binary);
      if (existsSync(direct) && statSync(direct).isFile()) return direct;
    }
    for (const app of list(subDir).filter((name) => name.endsWith('.app'))) {
      for (const binary of BROWSER_BINARIES) {
        const bundled = join(subDir, app, 'Contents', 'MacOS', binary);
        if (existsSync(bundled)) return bundled;
      }
    }
  }
  return null;
}

/** The newest Chromium in a Playwright cache folder: a full Chromium first, then the headless shell. */
export function chromiumInPlaywrightCache(cacheDir) {
  let names;
  try {
    names = readdirSync(cacheDir);
  } catch {
    return null;
  }
  const revision = (name) => Number(name.slice(name.lastIndexOf('-') + 1)) || 0;
  for (const prefix of ['chromium-', 'chromium_headless_shell-']) {
    const folders = names
      .filter((name) => name.startsWith(prefix))
      .sort((a, b) => revision(b) - revision(a));
    for (const folder of folders) {
      const found = executableInPlaywrightFolder(join(cacheDir, folder));
      if (found) return found;
    }
  }
  return null;
}

async function chromiumFromPlaywrightPackage(resolveFrom) {
  for (const from of resolveFrom) {
    const require = createRequire(join(from, 'package.json'));
    for (const name of ['playwright', 'playwright-core']) {
      try {
        const loaded = await import(pathToFileURL(require.resolve(name)).href);
        const path = (loaded.chromium ?? loaded.default?.chromium)?.executablePath();
        if (path && existsSync(path)) return path;
      } catch {
        // Not installed here, or installed without a downloaded browser: try the next place.
      }
    }
  }
  return null;
}

/**
 * Returns { path, source } for the browser to use, or null.
 * Order: Playwright package, Playwright cache folder, CHROME_BIN, installed browsers.
 */
export async function findBrowser({
  env = process.env,
  home = homedir(),
  resolveFrom = [REPO_ROOT, join(REPO_ROOT, 'example')],
  installed = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ],
} = {}) {
  const fromPackage = await chromiumFromPlaywrightPackage(resolveFrom);
  if (fromPackage) return { path: fromPackage, source: 'Playwright package' };

  const caches = [
    env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0'
      ? env.PLAYWRIGHT_BROWSERS_PATH
      : null,
    join(home, 'Library', 'Caches', 'ms-playwright'),
    join(home, '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const cache of caches) {
    const found = chromiumInPlaywrightCache(cache);
    if (found) return { path: found, source: `Playwright cache ${cache}` };
  }

  if (env.CHROME_BIN && existsSync(env.CHROME_BIN))
    return { path: env.CHROME_BIN, source: 'CHROME_BIN' };

  for (const candidate of installed) {
    if (existsSync(candidate)) return { path: candidate, source: 'installed browser' };
  }
  const dirs = (env.PATH ?? '').split(':').filter(Boolean);
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    for (const dir of dirs) {
      const full = join(dir, bin);
      if (existsSync(full)) return { path: full, source: 'installed browser on PATH' };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Static server, browser process and the DevTools connection

function startStaticServer(rootDir) {
  const rootPrefix = rootDir.endsWith(sep) ? rootDir : rootDir + sep;
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      let reqPath;
      try {
        reqPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
      } catch {
        reqPath = '/';
      }
      const rel = reqPath.endsWith('/') ? `${reqPath}index.html` : reqPath;
      const full = resolve(rootDir, rel.replace(/^\/+/, ''));
      if (!full.startsWith(rootPrefix) || !existsSync(full) || !statSync(full).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const type = MIME_TYPES[extname(full)] ?? 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(readFileSync(full));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolvePromise({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function launchChrome(executable, userDataDir) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      executable,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for the browser to start (${executable}):\n${output}`));
    }, 15000);
    const onData = (chunk) => {
      output += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolvePromise({ child, wsUrl: match[1] });
      }
    };
    child.stderr.on('data', onData);
    child.stdout.on('data', onData);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start the browser (${executable}): ${error.message}`));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The browser exited early with code ${code} (${executable}):\n${output}`));
    });
  });
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
        else entry.resolve(msg.result ?? {});
      } else {
        for (const listener of this.listeners) listener(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { method, resolve: resolvePromise, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolvePromise, reject) => {
    ws.addEventListener('open', resolvePromise, { once: true });
    ws.addEventListener(
      'error',
      (err) => reject(new Error(`WebSocket failed: ${err.message ?? 'error'}`)),
      { once: true },
    );
  });
  return new CdpClient(ws);
}

/** Starts one headless browser. Call close() when done. */
export async function launchBrowser(executable) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'starter-smoke-'));
  let child;
  let cdp;
  const close = async () => {
    cdp?.ws?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise((done) => {
        const giveUp = setTimeout(done, 3000);
        child.once('exit', () => {
          clearTimeout(giveUp);
          done();
        });
        child.kill('SIGKILL');
      });
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // A leftover temporary profile is not a reason to fail the check.
    }
  };
  try {
    const launched = await launchChrome(executable, userDataDir);
    child = launched.child;
    cdp = await connectCdp(launched.wsUrl);
    return { cdp, close };
  } catch (error) {
    await close();
    throw error;
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Code that runs inside the page

/**
 * Installed in every page as window.__starterSmoke. It must stay self-contained: it is sent to
 * the browser as text, so it cannot use anything declared outside its own body.
 */
export function pageHelpers() {
  const norm = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

  const isVisible = (el) => {
    if (!el.isConnected || el.getClientRects().length === 0) return false;
    if (typeof el.checkVisibility === 'function')
      return el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true });
    return getComputedStyle(el).visibility !== 'hidden';
  };

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const role = roleOf(el);
    const name = norm(nameOf(el)).slice(0, 60);
    return `<${tag}${id}>${role ? ` role=${role}` : ''}${name ? ` "${name}"` : ''}`;
  };

  const INPUT_ROLES = {
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
  };
  const TAG_ROLES = {
    button: 'button',
    summary: 'button',
    textarea: 'textbox',
    option: 'option',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    h5: 'heading',
    h6: 'heading',
    ul: 'list',
    ol: 'list',
    li: 'listitem',
    nav: 'navigation',
    main: 'main',
    header: 'banner',
    footer: 'contentinfo',
    aside: 'complementary',
    form: 'form',
    section: 'region',
    article: 'article',
    dialog: 'dialog',
    table: 'table',
    tr: 'row',
    td: 'cell',
    th: 'columnheader',
    progress: 'progressbar',
    output: 'status',
    fieldset: 'group',
    hr: 'separator',
    p: 'paragraph',
  };

  function roleOf(el) {
    const explicit = norm(el.getAttribute('role')).split(' ')[0];
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : null;
    if (tag === 'img') return el.getAttribute('alt') === '' ? 'presentation' : 'img';
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (type === 'hidden') return null;
      if (INPUT_ROLES[type]) return INPUT_ROLES[type];
      return el.hasAttribute('list') ? 'combobox' : 'textbox';
    }
    return TAG_ROLES[tag] ?? null;
  }

  function nameOf(el) {
    const labelledBy = norm(el.getAttribute('aria-labelledby'));
    if (labelledBy) {
      const text = labelledBy
        .split(' ')
        .map((id) => norm(el.ownerDocument.getElementById(id)?.textContent))
        .filter(Boolean)
        .join(' ');
      if (text) return text;
    }
    const ariaLabel = norm(el.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const labels = [...(el.labels ?? [])].map((label) => norm(label.textContent)).filter(Boolean);
      if (labels.length > 0) return labels.join(' ');
      const type = (el.getAttribute('type') ?? '').toLowerCase();
      if (['button', 'submit', 'reset'].includes(type) && el.value) return norm(el.value);
      return norm(
        el.getAttribute('alt') ?? el.getAttribute('placeholder') ?? el.getAttribute('title'),
      );
    }
    if (tag === 'img') return norm(el.getAttribute('alt') ?? el.getAttribute('title'));
    if (tag === 'fieldset') {
      const legend = norm(el.querySelector('legend')?.textContent);
      if (legend) return legend;
    }
    if (tag === 'table') {
      const caption = norm(el.querySelector('caption')?.textContent);
      if (caption) return caption;
    }
    return norm(el.textContent) || norm(el.getAttribute('title'));
  }

  /** target: a CSS selector string, or { role, name?, exact?, nameSource?, nameFlags? }. */
  function findAll(target) {
    if (typeof target === 'string') return [...document.querySelectorAll(target)].filter(isVisible);
    const matchName = (el) => {
      if (target.nameSource !== undefined)
        return new RegExp(target.nameSource, target.nameFlags).test(nameOf(el));
      if (target.name === undefined) return true;
      const wanted = norm(target.name);
      return target.exact === false ? nameOf(el).includes(wanted) : nameOf(el) === wanted;
    };
    return [...document.querySelectorAll('*')].filter(
      (el) => roleOf(el) === target.role && isVisible(el) && matchName(el),
    );
  }

  /** Where to click the first match, or why it cannot be clicked yet. */
  function locate(target) {
    const el = findAll(target)[0];
    if (!el) return { found: false };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    const blocked =
      el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'
        ? 'it is disabled'
        : !hit
          ? 'its centre is outside the viewport'
          : el.contains(hit) || hit.contains(el)
            ? null
            : `it is covered by ${describe(hit)}`;
    return { found: true, x, y, blocked, description: describe(el) };
  }

  function focus(target) {
    const el = findAll(target)[0];
    if (!el) return { found: false };
    el.focus();
    return { found: true, focused: deepActive() === el, description: describe(el) };
  }

  function deepActive() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active && active !== document.body && active !== document.documentElement
      ? active
      : null;
  }

  // Tab order. Radio buttons that share a name are one stop, as in the browser.
  const ids = new WeakMap();
  let nextId = 1;
  const stopId = (el) => {
    if (el.tagName === 'INPUT' && el.type === 'radio' && el.name) return `radio:${el.name}`;
    if (!ids.has(el)) ids.set(el, `stop:${nextId++}`);
    return ids.get(el);
  };

  /** Visible elements a person should be able to reach with Tab, in document order. */
  function tabStops() {
    const modals = [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].filter(
      (el) => isVisible(el) && (el.tagName !== 'DIALOG' || el.matches(':modal')),
    );
    const scope = modals.at(-1) ?? document;
    const seen = new Set();
    const stops = [];
    for (const el of scope.querySelectorAll(
      'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]',
    )) {
      if (el.tabIndex < 0 || el.matches(':disabled') || el.closest('[inert]') || !isVisible(el))
        continue;
      const id = stopId(el);
      if (seen.has(id)) continue;
      seen.add(id);
      stops.push({ id, description: describe(el) });
    }
    return stops;
  }

  function activeStop() {
    const el = deepActive();
    return el ? { id: stopId(el), description: describe(el) } : null;
  }

  function overflow(viewportWidth) {
    const pageWidth = document.documentElement.scrollWidth;
    if (pageWidth <= viewportWidth) return null;
    const widest = [...document.body.querySelectorAll('*')]
      .filter((el) => isVisible(el) && el.getBoundingClientRect().right > viewportWidth + 0.5)
      .slice(-3)
      .map((el) => `${describe(el)} ends at ${Math.round(el.getBoundingClientRect().right)}px`);
    return { pageWidth, widest };
  }

  const hasContent = () =>
    norm(document.body?.innerText ?? document.body?.textContent).length > 0 ||
    Boolean(document.body?.querySelector('canvas, svg, img, video, input, button'));

  const editable = () => {
    const el = deepActive();
    if (!el) return null;
    const isField =
      el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' &&
        ['textbox', 'searchbox', 'spinbutton', 'combobox'].includes(roleOf(el)) &&
        !el.readOnly);
    return { isField: Boolean(isField) && !el.matches(':disabled'), description: describe(el) };
  };

  return {
    roleOf,
    nameOf,
    findAll,
    locate,
    focus,
    tabStops,
    activeStop,
    overflow,
    hasContent,
    editable,
    describe,
  };
}

const HELPERS_SOURCE = `Object.defineProperty(window, '__starterSmoke', { value: (${pageHelpers.toString()})(), configurable: true });`;

// ---------------------------------------------------------------------------------------------
// Keys

const NAMED_KEYS = {
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};
const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** Turns 'Shift+Tab', 'Enter', 'a' or 'Control+a' into what the browser needs to press it. */
export function parseKey(spec) {
  const parts = spec === '+' ? ['+'] : spec.split('+').map((part) => (part === '' ? '+' : part));
  const name = parts.pop();
  let modifiers = 0;
  for (const modifier of parts) {
    if (!(modifier in MODIFIER_BITS))
      throw new Error(
        `Unknown modifier "${modifier}" in key "${spec}". Use Shift, Control, Alt or Meta.`,
      );
    modifiers |= MODIFIER_BITS[modifier];
  }
  let base = NAMED_KEYS[name];
  if (!base) {
    if ([...name].length !== 1)
      throw new Error(
        `Unknown key "${spec}". Use one character or one of: ${Object.keys(NAMED_KEYS)
          .filter((key) => key !== ' ')
          .join(', ')}.`,
      );
    const upper = name.toUpperCase();
    const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(name) ? `Digit${name}` : '';
    const key = modifiers & MODIFIER_BITS.Shift ? upper : name;
    base = { key, code, keyCode: upper.charCodeAt(0), text: key };
  }
  // A key pressed with Control, Alt or Meta is a shortcut, not typed text.
  const typed = modifiers & ~MODIFIER_BITS.Shift ? undefined : base.text;
  return { key: base.key, code: base.code, keyCode: base.keyCode, text: typed, modifiers };
}

// ---------------------------------------------------------------------------------------------
// One page in one viewport

const viewportLabel = (viewport) => `${viewport.name} ${viewport.width}x${viewport.height}`;

function serialiseTarget(target) {
  if (typeof target === 'string') return target;
  if (!target || typeof target.role !== 'string')
    throw new Error('A target is a CSS selector string or { role, name }.');
  if (target.name instanceof RegExp)
    return { role: target.role, nameSource: target.name.source, nameFlags: target.name.flags };
  return { role: target.role, name: target.name, exact: target.exact };
}

const showTarget = (target) =>
  typeof target === 'string'
    ? `"${target}"`
    : `${target.role}${target.name === undefined ? '' : ` named ${target.name instanceof RegExp ? String(target.name) : JSON.stringify(target.name)}`}`;

/** Opens the app in a new tab with cleared storage and returns the driver plus its bookkeeping. */
async function openPage(cdp, baseUrl, viewport) {
  const origin = new URL(baseUrl).origin;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => cdp.send(method, params, sessionId);

  const errors = [];
  const note = (message) => {
    if (!errors.includes(message)) errors.push(message);
  };
  const requests = new Map();
  let lastNetworkActivity = Date.now();
  const off = cdp.onEvent((msg) => {
    if (msg.sessionId !== sessionId) return;
    const params = msg.params ?? {};
    switch (msg.method) {
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails ?? {};
        note(`Uncaught exception: ${details.exception?.description ?? details.text ?? 'unknown'}`);
        break;
      }
      case 'Runtime.consoleAPICalled':
        if (params.type === 'error' || params.type === 'assert') {
          const text = (params.args ?? [])
            .map((arg) => arg.value ?? arg.description ?? arg.type)
            .join(' ');
          note(`Console error: ${text}`);
        }
        break;
      case 'Network.requestWillBeSent': {
        const url = params.request?.url ?? '';
        requests.set(params.requestId, url);
        lastNetworkActivity = Date.now();
        if (/^(https?|wss?):/i.test(url) && new URL(url).host !== new URL(origin).host)
          note(`Request to another server: ${url}`);
        break;
      }
      case 'Network.webSocketCreated':
        if (new URL(params.url).host !== new URL(origin).host)
          note(`Request to another server: ${params.url}`);
        break;
      case 'Network.responseReceived':
        if (params.response?.status >= 400 && !params.response.url.endsWith('/favicon.ico'))
          note(`HTTP ${params.response.status}: ${params.response.url}`);
        break;
      case 'Network.loadingFinished':
        requests.delete(params.requestId);
        lastNetworkActivity = Date.now();
        break;
      case 'Network.loadingFailed': {
        const url = requests.get(params.requestId) ?? 'unknown URL';
        requests.delete(params.requestId);
        lastNetworkActivity = Date.now();
        // A request the page itself cancelled (AbortController, navigation) is not a failure.
        if (!params.canceled && !url.endsWith('/favicon.ico'))
          note(`Request failed (${params.errorText}): ${url}`);
        break;
      }
    }
  });

  const evaluateSource = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const details = res.exceptionDetails;
      throw new Error(`Error in the page: ${details.exception?.description ?? details.text}`);
    }
    return res.result?.value;
  };
  const sourceOf = (fnOrExpression, args) =>
    typeof fnOrExpression === 'function'
      ? `(${fnOrExpression.toString()})(...${JSON.stringify(args)})`
      : String(fnOrExpression);
  const helper = (name, ...args) =>
    evaluateSource(`window.__starterSmoke.${name}(...${JSON.stringify(args)})`);

  const text = () => evaluateSource('document.body?.innerText ?? ""');

  const waitFor = async (condition, { label, timeout = DEFAULT_TIMEOUT_MS, args = [] } = {}) => {
    const source = sourceOf(condition, args);
    const deadline = Date.now() + timeout;
    for (;;) {
      const value = await evaluateSource(source);
      if (value) return value;
      if (Date.now() > deadline) break;
      await delay(25);
    }
    const visible = (await text()).slice(0, 2000);
    throw new Error(
      `Timed out after ${timeout} ms waiting for: ${label ?? source}\nVisible text:\n${visible}`,
    );
  };

  const waitUntilSettled = async () => {
    await waitFor('document.readyState === "complete" && Boolean(window.__starterSmoke)', {
      label: 'the page to finish loading',
    });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && (requests.size > 0 || Date.now() - lastNetworkActivity < 150))
      await delay(25);
  };

  /** Polls a page helper until it reports a usable match, so steps need no sleeps. */
  const resolveTarget = async (helperName, target, timeout, usable) => {
    const wire = serialiseTarget(target);
    const deadline = Date.now() + timeout;
    let last = { found: false };
    for (;;) {
      last = await helper(helperName, wire);
      if (last.found && usable(last)) return last;
      if (Date.now() > deadline) break;
      await delay(25);
    }
    const reason = last.found
      ? `${last.description} was found, but ${last.blocked ?? 'it did not take focus'}`
      : 'nothing visible matches';
    const visible = (await text()).slice(0, 2000);
    throw new Error(
      `Could not ${helperName === 'locate' ? 'click' : 'focus'} ${showTarget(target)}: ${reason}.\nVisible text:\n${visible}`,
    );
  };

  const press = async (spec) => {
    const { key, code, keyCode, text: typed, modifiers } = parseKey(spec);
    const common = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
    await send('Input.dispatchKeyEvent', {
      type: typed === undefined ? 'rawKeyDown' : 'keyDown',
      ...common,
      ...(typed === undefined ? {} : { text: typed, unmodifiedText: typed }),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
  };

  const expectNoOverflow = async (label = 'the page') => {
    const found = await helper('overflow', viewport.width);
    if (!found) return;
    const culprits =
      found.widest.length > 0 ? `\nWidest elements:\n  ${found.widest.join('\n  ')}` : '';
    throw new Error(
      `Horizontal overflow on ${label}: the page is ${found.pageWidth}px wide in a ${viewport.width}px viewport.${culprits}`,
    );
  };

  const page = {
    viewport,
    evaluate: (fnOrExpression, ...args) => evaluateSource(sourceOf(fnOrExpression, args)),
    waitFor,
    text,
    press,
    expectNoOverflow,
    async click(target, { timeout = DEFAULT_TIMEOUT_MS } = {}) {
      const { x, y } = await resolveTarget('locate', target, timeout, (found) => !found.blocked);
      const mouse = { x, y, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse });
    },
    async focus(target, { timeout = DEFAULT_TIMEOUT_MS } = {}) {
      await resolveTarget('focus', target, timeout, (found) => found.focused);
    },
    async type(value) {
      const field = await helper('editable');
      if (!field?.isField)
        throw new Error(
          `Cannot type: ${field ? `${field.description} has focus and is not a text field` : 'nothing has focus'}. Call page.focus(target) or page.click(target) first.`,
        );
      await send('Input.insertText', { text: String(value) });
    },
    async reload() {
      await send('Page.reload');
      await waitUntilSettled();
    },
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.mobile ? 2 : 1,
    mobile: viewport.mobile,
  });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: HELPERS_SOURCE });
  await send('Page.navigate', { url: baseUrl });
  await waitUntilSettled();

  return {
    page,
    helper,
    errors,
    async close() {
      off();
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    },
  };
}

function failOnPageErrors(errors, when) {
  if (errors.length === 0) return;
  throw new Error(`The page reported ${errors.length} error(s) ${when}:\n  ${errors.join('\n  ')}`);
}

/** Presses Tab through the page and returns a short description of what it saw. */
async function checkTabOrder({ page, helper }) {
  const stops = await helper('tabStops');
  if (stops.length === 0) return 'no focusable elements to Tab through';
  const walkAll = stops.length <= MAX_TAB_STOPS;
  const presses = Math.min(stops.length, MAX_TAB_STOPS) + 2;
  const visited = new Map();
  let previous = null;
  let offPage = 0;
  for (let i = 0; i < presses; i += 1) {
    await page.press('Tab');
    const active = await helper('activeStop');
    if (!active) {
      // Focus may pass through the browser's own controls once when it wraps around.
      offPage += 1;
      if (offPage > 2) break;
      previous = null;
      continue;
    }
    if (previous === active.id && stops.length > 1)
      throw new Error(
        `Keyboard focus is stuck: pressing Tab on ${active.description} left focus where it was.`,
      );
    if (visited.has(active.id)) break;
    visited.set(active.id, active.description);
    previous = active.id;
  }
  if (visited.size === 0)
    throw new Error(
      `Pressing Tab never moved focus into the page, which has ${stops.length} visible focusable element(s), starting with ${stops[0].description}.`,
    );
  if (walkAll) {
    // Focusing a field can change the page, so only elements that are still there count.
    const still = new Set((await helper('tabStops')).map((stop) => stop.id));
    const missed = stops.filter((stop) => still.has(stop.id) && !visited.has(stop.id));
    if (missed.length > 0)
      throw new Error(
        `Tab never reached ${missed.length} visible focusable element(s): ${missed
          .slice(0, 5)
          .map((stop) => stop.description)
          .join(', ')}. Focus went through: ${[...visited.values()].join(' -> ')}`,
      );
    return `Tab reached all ${stops.length} focusable element(s)`;
  }
  return `Tab moved through the first ${visited.size} of ${stops.length} focusable elements`;
}

async function checkViewport(cdp, baseUrl, viewport, appSmoke, contentTimeout) {
  const notes = [];
  const run = async (stage, body) => {
    const opened = await openPage(cdp, baseUrl, viewport);
    try {
      await body(opened);
      failOnPageErrors(opened.errors, `during ${stage}`);
    } catch (error) {
      // Page errors usually explain a failed step, so show them with it.
      const extra =
        opened.errors.length > 0 && !String(error.message).includes('The page reported')
          ? `\nThe page also reported:\n  ${opened.errors.join('\n  ')}`
          : '';
      throw new Error(`[${viewportLabel(viewport)}, ${stage}] ${error.message}${extra}`, {
        cause: error,
      });
    } finally {
      await opened.close();
    }
  };

  await run('general checks', async (opened) => {
    if (!(await opened.helper('hasContent')))
      await opened.page.waitFor('window.__starterSmoke.hasContent()', {
        label: 'the app to show anything at all',
        timeout: contentTimeout,
      });
    failOnPageErrors(opened.errors, 'while loading');
    await opened.page.expectNoOverflow('the first screen');
    notes.push('loads clean', 'no horizontal overflow');
    notes.push(await checkTabOrder(opened));
    await opened.page.expectNoOverflow('the first screen after pressing Tab');
  });

  if (appSmoke) {
    await run('app steps', async (opened) => {
      // Steps that only look at the page prove nothing the general checks did not. Count what the
      // steps actually do to it.
      let actions = 0;
      const counted = { ...opened.page };
      for (const name of ['click', 'press', 'type']) {
        counted[name] = (...args) => {
          actions += 1;
          return opened.page[name](...args);
        };
      }
      await appSmoke(counted, { viewport });
      if (actions === 0 && process.env.SMOKE_ALLOW_PASSIVE !== '1')
        throw new Error(
          'example/test/smoke.mjs never clicked, pressed a key or typed. Drive each thing a person can do in the app at least once and check what the page shows afterwards; unit tests in jsdom do not show focus, layout or timing faults. (Set SMOKE_ALLOW_PASSIVE=1 for an app with nothing to operate.)',
        );
      await opened.page.expectNoOverflow('the screen the app steps ended on');
    });
    notes.push('app steps passed');
  }
  return notes;
}

/** Loads the app's own smoke steps, or returns null when the app has none. */
export async function loadAppSmoke(file) {
  if (!existsSync(file)) return null;
  const loaded = await import(pathToFileURL(file).href);
  const fn = typeof loaded.default === 'function' ? loaded.default : loaded.smoke;
  if (typeof fn !== 'function')
    throw new Error(`${file} must export an async function as its default export (or as "smoke").`);
  return fn;
}

/**
 * Runs every check against one built site with an already started browser.
 * Returns one summary line per viewport; throws on the first failure.
 */
export async function smokeSite(
  cdp,
  {
    distDir = DIST_DIR,
    appSmoke = null,
    viewports = VIEWPORTS,
    contentTimeout = DEFAULT_TIMEOUT_MS,
  },
) {
  if (!existsSync(join(distDir, 'index.html')))
    throw new Error(
      `Missing built web output at ${distDir}. Run "npm run build --workspace example" first.`,
    );
  const { server, url } = await startStaticServer(resolve(distDir));
  try {
    const lines = [];
    for (const viewport of viewports) {
      const notes = await checkViewport(cdp, url, viewport, appSmoke, contentTimeout);
      lines.push(`${viewportLabel(viewport)}: ${notes.join('; ')}`);
    }
    return lines;
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

/** Finds a browser, or decides what a missing one means. Returns null when the run is skipped. */
export async function browserOrSkip(what, env = process.env, find = findBrowser) {
  const browser = await find({ env });
  if (browser) return browser;
  const missing =
    'no Chromium or Chrome was found. Install one with "npx playwright install chromium" or point CHROME_BIN at a browser';
  if (env.SMOKE_OPTIONAL !== '1' && env.CHROME_REQUIRED === '1')
    throw new Error(`${what} cannot run: ${missing}. (CHROME_REQUIRED=1 makes this a failure.)`);
  console.log(`SKIPPED: ${what} did not run because ${missing}.`);
  return null;
}

async function main() {
  if (!existsSync(join(DIST_DIR, 'index.html')))
    throw new Error(
      `Missing built web output at ${DIST_DIR}. Run "npm run build --workspace example" first.`,
    );
  const appSmoke = await loadAppSmoke(APP_SMOKE_FILE);
  if (!appSmoke && process.env.SMOKE_ALLOW_PASSIVE !== '1')
    throw new Error(
      `Missing ${APP_SMOKE_FILE}. Write the app's own steps there: drive each thing a person can do at least once. (Set SMOKE_ALLOW_PASSIVE=1 for an app with nothing to operate.)`,
    );
  const browser = await browserOrSkip('Browser smoke');
  if (!browser) return;
  console.log(`Browser: ${browser.path} (${browser.source})`);
  const { cdp, close } = await launchBrowser(browser.path);
  try {
    const lines = await smokeSite(cdp, { appSmoke });
    for (const line of lines) console.log(`  ${line}`);
    console.log(
      appSmoke
        ? 'Browser smoke passed: general checks and the app steps in example/test/smoke.mjs.'
        : 'Browser smoke passed: general checks only (no example/test/smoke.mjs).',
    );
  } finally {
    await close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`Browser smoke FAILED: ${err.message}`);
    process.exit(1);
  });
}
