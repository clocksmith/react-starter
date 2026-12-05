// Built-browser smoke check over CDP for phone (390x844) and desktop (1440x900).
// Exercises keyboard focus navigation, task completion, account switching with work in flight,
// horizontal overflow bounds, and zero console/page/network errors against example/dist/web.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const DIST_DIR = join(REPO_ROOT, 'example', 'dist', 'web');

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const dir of dirs) {
      const full = join(dir, bin);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function startStaticServer(rootDir) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const full = resolve(rootDir, rel);
      if (!full.startsWith(rootDir) || !existsSync(full) || !statSync(full).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const type = MIME_TYPES[extname(full)] ?? 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type });
      res.end(readFileSync(full));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({ server, url: `http://127.0.0.1:${addr.port}` });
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
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for headless Chrome DevTools URL. Output:\n${stderr}`));
    }, 15000);
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolvePromise({ child, wsUrl: match[1] });
      }
    };
    child.stderr.on('data', onData);
    child.stdout.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}:\n${stderr}`));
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
      {
        once: true,
      },
    );
  });
  return new CdpClient(ws);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalJs(cdp, sessionId, expression) {
  const res = await cdp.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (res.exceptionDetails) {
    throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function waitFor(cdp, sessionId, predicateExpr, label, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(cdp, sessionId, predicateExpr)) return;
    await delay(25);
  }
  const text = await evalJs(cdp, sessionId, 'document.body?.innerText ?? ""');
  throw new Error(`Timed out waiting for: ${label}\nVisible text:\n${text}`);
}

async function pressKey(cdp, sessionId, key, code, keyCode) {
  const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
  await cdp.send(
    'Input.dispatchKeyEvent',
    {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      ...(text !== undefined ? { text, unmodifiedText: text } : {}),
    },
    sessionId,
  );
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode },
    sessionId,
  );
}

async function checkViewport(cdp, baseUrl, viewport) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const errors = [];
  const off = cdp.onEvent((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(`Uncaught exception: ${msg.params?.exceptionDetails?.text ?? 'unknown'}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      errors.push(
        `Console error: ${(msg.params.args ?? []).map((a) => a.value ?? a.description).join(' ')}`,
      );
    } else if (
      msg.method === 'Network.responseReceived' &&
      msg.params?.response?.status >= 400 &&
      !msg.params.response.url.endsWith('/favicon.ico')
    ) {
      errors.push(`HTTP ${msg.params.response.status}: ${msg.params.response.url}`);
    }
  });

  try {
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.mobile ? 2 : 1,
        mobile: viewport.mobile,
      },
      sessionId,
    );
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);

    const assertNoOverflow = async (screenName) => {
      const metrics = await evalJs(
        cdp,
        sessionId,
        `({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`,
      );
      if (metrics.sw > metrics.iw) {
        throw new Error(
          `[${viewport.name}] Horizontal overflow on ${screenName}: scrollWidth=${metrics.sw} > innerWidth=${metrics.iw}`,
        );
      }
    };

    await cdp.send('Page.navigate', { url: baseUrl }, sessionId);
    await waitFor(
      cdp,
      sessionId,
      `document.body.innerText.includes('Choose your workspace')`,
      'sign-in heading',
    );
    await assertNoOverflow('sign-in');

    // Keyboard sign-in to Account A
    await evalJs(
      cdp,
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('Use account A')); b.focus(); })()`,
    );
    await pressKey(cdp, sessionId, 'Enter', 'Enter', 13);
    await waitFor(
      cdp,
      sessionId,
      `document.body.innerText.includes('A: Plan the first release')`,
      'Account A list',
    );
    await assertNoOverflow('account-a-list');

    // Keyboard open first task -> type note -> Tab to Complete -> Enter
    await evalJs(
      cdp,
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('A: Plan the first release')); b.focus(); })()`,
    );
    await pressKey(cdp, sessionId, ' ', 'Space', 32);
    await waitFor(
      cdp,
      sessionId,
      `Boolean(document.querySelector('textarea'))`,
      'task detail textarea',
    );
    await assertNoOverflow('account-a-detail');

    await evalJs(cdp, sessionId, `document.querySelector('textarea').focus()`);
    await cdp.send('Input.insertText', { text: 'Browser keyboard note' }, sessionId);
    await waitFor(
      cdp,
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('Complete task')); return Boolean(b && !b.disabled); })()`,
      'enabled Complete button',
    );
    await pressKey(cdp, sessionId, 'Tab', 'Tab', 9);
    const activeIsComplete = await evalJs(
      cdp,
      sessionId,
      `Boolean(document.activeElement?.textContent?.includes('Complete task'))`,
    );
    if (!activeIsComplete) {
      const activeText = await evalJs(
        cdp,
        sessionId,
        `document.activeElement?.outerHTML ?? 'none'`,
      );
      throw new Error(
        `[${viewport.name}] Expected Tab from textarea to focus Complete task button, got: ${activeText}`,
      );
    }
    await pressKey(cdp, sessionId, 'Enter', 'Enter', 13);
    await waitFor(
      cdp,
      sessionId,
      `document.body.innerText.includes('Completed')`,
      'completed status',
    );

    // Back to list -> open second task -> type draft + start completion -> immediately switch to Account B
    await evalJs(
      cdp,
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('Back to tasks')); b.click(); })()`,
    );
    await waitFor(
      cdp,
      sessionId,
      `document.body.innerText.includes('A: Review the checklist')`,
      'back to A list',
    );
    await evalJs(
      cdp,
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('A: Review the checklist')); b.click(); })()`,
    );
    await waitFor(
      cdp,
      sessionId,
      `Boolean(document.querySelector('textarea'))`,
      'second task textarea',
    );
    await evalJs(cdp, sessionId, `document.querySelector('textarea').focus()`);
    await cdp.send('Input.insertText', { text: 'Inflight private draft A' }, sessionId);
    await evalJs(
      cdp,
      sessionId,
      `(() => {
        const complete = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('Complete task'));
        const switchB = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('Use account B'));
        complete.click();
        switchB.click();
      })()`,
    );

    await waitFor(
      cdp,
      sessionId,
      `document.body.innerText.includes('B: Plan the first release')`,
      'Account B list',
    );
    await delay(150);
    await assertNoOverflow('account-b-list');

    const bodyText = await evalJs(cdp, sessionId, `document.body.innerText`);
    if (bodyText.includes('Inflight private draft A') || bodyText.includes('A: ')) {
      throw new Error(`[${viewport.name}] Account A state leaked into Account B:\n${bodyText}`);
    }
    if (errors.length > 0) {
      throw new Error(`[${viewport.name}] Runtime/network errors:\n${errors.join('\n')}`);
    }
  } finally {
    off();
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

async function main() {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    throw new Error(
      `Missing built web output at ${DIST_DIR}. Run "npm run build --workspace example" first.`,
    );
  }
  const chrome = findChrome();
  if (!chrome) {
    if (process.env.CHROME_REQUIRED === '1') {
      throw new Error('CHROME_REQUIRED=1 is set, but no Chrome/Chromium binary was found.');
    }
    console.log(
      'Browser smoke skipped: no Chrome/Chromium binary found (set CHROME_REQUIRED=1 to require).',
    );
    return;
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'starter-smoke-'));
  const { server, url } = await startStaticServer(DIST_DIR);
  let child;
  let cdp;
  try {
    const launched = await launchChrome(chrome, userDataDir);
    child = launched.child;
    cdp = await connectCdp(launched.wsUrl);
    for (const viewport of [
      { name: 'phone', width: 390, height: 844, mobile: true },
      { name: 'desktop', width: 1440, height: 900, mobile: false },
    ]) {
      await checkViewport(cdp, url, viewport);
    }
    console.log('Browser smoke passed on phone (390x844) and desktop (1440x900).');
  } finally {
    cdp?.ws?.close();
    child?.kill('SIGKILL');
    await new Promise((r) => server.close(r));
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
