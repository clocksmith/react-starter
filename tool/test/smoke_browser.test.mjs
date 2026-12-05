// @vitest-environment jsdom
// The parts of the browser smoke check that need no browser. What the check does in a real
// browser, including every way it must fail, is covered by tool/test/smoke_selftest.mjs.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserOrSkip,
  findBrowser,
  loadAppSmoke,
  pageHelpers,
  parseKey,
} from '../smoke_browser.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  document.body.innerHTML = '';
});

function folder(files = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'starter-smoke-test-')));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
    chmodSync(join(root, path), 0o755);
  }
  return root;
}

const macCache = 'Library/Caches/ms-playwright';
const fullChromium = `${macCache}/chromium-1200/chrome-mac/Chromium.app/Contents/MacOS/Chromium`;
const oldShell = `${macCache}/chromium_headless_shell-1208/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const newShell = `${macCache}/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const linuxChromium = '.cache/ms-playwright/chromium-1300/chrome-linux/chrome';

describe('findBrowser', () => {
  const nowhere = { env: { PATH: '' }, resolveFrom: [], installed: [] };

  it('returns null when there is no browser anywhere', async () => {
    expect(await findBrowser({ ...nowhere, home: folder() })).toBeNull();
  });

  it('prefers a resolvable Playwright package over everything else', async () => {
    const home = folder({ [fullChromium]: '', 'bin/chrome': '', 'bundled/chromium': '' });
    for (const name of ['playwright', 'playwright-core']) {
      const project = folder({
        'package.json': '{}',
        [`node_modules/${name}/package.json`]: JSON.stringify({ name, main: 'index.js' }),
        [`node_modules/${name}/index.js`]: `module.exports = { chromium: { executablePath: () => ${JSON.stringify(join(home, 'bundled/chromium'))} } };\n`,
      });
      expect(
        await findBrowser({
          env: { PATH: '', CHROME_BIN: join(home, 'bin/chrome') },
          home,
          resolveFrom: [project],
          installed: [],
        }),
      ).toEqual({ path: join(home, 'bundled/chromium'), source: 'Playwright package' });
    }
  });

  it('skips a Playwright package whose browser was never downloaded', async () => {
    const home = folder({ [newShell]: '' });
    const project = folder({
      'package.json': '{}',
      'node_modules/playwright/package.json': JSON.stringify({ name: 'playwright', main: 'i.js' }),
      'node_modules/playwright/i.js': `module.exports = { chromium: { executablePath: () => '/no/such/browser' } };\n`,
    });
    const found = await findBrowser({ ...nowhere, home, resolveFrom: [project] });
    expect(found.path).toBe(join(home, newShell));
  });

  it('uses the Playwright cache before CHROME_BIN: full Chromium first, then the newest shell', async () => {
    const both = folder({ [fullChromium]: '', [oldShell]: '', [newShell]: '', 'bin/chrome': '' });
    const env = { PATH: '', CHROME_BIN: join(both, 'bin/chrome') };
    expect((await findBrowser({ ...nowhere, env, home: both })).path).toBe(
      join(both, fullChromium),
    );
    const shells = folder({ [oldShell]: '', [newShell]: '' });
    expect((await findBrowser({ ...nowhere, home: shells })).path).toBe(join(shells, newShell));
    const linux = folder({ [linuxChromium]: '' });
    expect((await findBrowser({ ...nowhere, home: linux })).path).toBe(join(linux, linuxChromium));
    const custom = folder({ 'browsers/chromium-9/chrome-linux/chrome': '' });
    expect(
      (
        await findBrowser({
          ...nowhere,
          env: { PATH: '', PLAYWRIGHT_BROWSERS_PATH: join(custom, 'browsers') },
          home: both,
        })
      ).path,
    ).toBe(join(custom, 'browsers/chromium-9/chrome-linux/chrome'));
  });

  it('falls back to CHROME_BIN, then installed browsers, then PATH', async () => {
    const home = folder({ 'bin/chrome': '', 'apps/Chrome': '', 'path/chromium': '' });
    const installed = [join(home, 'apps/Missing'), join(home, 'apps/Chrome')];
    const path = { PATH: join(home, 'path') };
    expect(
      await findBrowser({
        ...nowhere,
        env: { ...path, CHROME_BIN: join(home, 'bin/chrome') },
        home,
        installed,
      }),
    ).toEqual({ path: join(home, 'bin/chrome'), source: 'CHROME_BIN' });
    expect(
      await findBrowser({ ...nowhere, env: { ...path, CHROME_BIN: '/no/such' }, home, installed }),
    ).toEqual({ path: join(home, 'apps/Chrome'), source: 'installed browser' });
    expect(await findBrowser({ ...nowhere, env: path, home })).toEqual({
      path: join(home, 'path/chromium'),
      source: 'installed browser on PATH',
    });
  });
});

describe('browserOrSkip', () => {
  const none = async () => null;

  it('returns the browser when there is one', async () => {
    const browser = { path: '/b', source: 'CHROME_BIN' };
    expect(
      await browserOrSkip('Browser smoke', { CHROME_REQUIRED: '1' }, async () => browser),
    ).toBe(browser);
  });

  it('skips with one SKIPPED line when no browser is found', async () => {
    for (const env of [
      {},
      { SMOKE_OPTIONAL: '1' },
      { SMOKE_OPTIONAL: '1', CHROME_REQUIRED: '1' },
    ]) {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      expect(await browserOrSkip('Browser smoke', env, none)).toBeNull();
      expect(log.mock.calls.map(([line]) => line)).toEqual([
        expect.stringMatching(/^SKIPPED: Browser smoke did not run because no Chromium or Chrome/),
      ]);
      log.mockRestore();
    }
  });

  it('fails when CHROME_REQUIRED=1 and the skip was not allowed', async () => {
    await expect(browserOrSkip('Browser smoke', { CHROME_REQUIRED: '1' }, none)).rejects.toThrow(
      /Browser smoke cannot run: no Chromium or Chrome was found/,
    );
    await expect(
      browserOrSkip('Browser smoke', { CHROME_REQUIRED: '1', SMOKE_OPTIONAL: '0' }, none),
    ).rejects.toThrow(/CHROME_REQUIRED=1/);
  });
});

describe('loadAppSmoke', () => {
  it('returns null without a file, the exported function with one, and rejects other exports', async () => {
    // Under node_modules so the test runner loads these files as they are, like Node does.
    const root = join(
      folder({
        'node_modules/steps/default.mjs': `export default async function steps() { return 'default'; }\n`,
        'node_modules/steps/named.mjs': `export const smoke = async () => 'named';\n`,
        'node_modules/steps/wrong.mjs': `export const steps = 1;\n`,
      }),
      'node_modules/steps',
    );
    expect(await loadAppSmoke(join(root, 'missing.mjs'))).toBeNull();
    expect(await (await loadAppSmoke(join(root, 'default.mjs')))()).toBe('default');
    expect(await (await loadAppSmoke(join(root, 'named.mjs')))()).toBe('named');
    await expect(loadAppSmoke(join(root, 'wrong.mjs'))).rejects.toThrow(
      /must export an async function/,
    );
  });
});

describe('parseKey', () => {
  it('reads named keys, characters and modifiers', () => {
    expect(parseKey('Tab')).toEqual({ key: 'Tab', code: 'Tab', keyCode: 9, modifiers: 0 });
    expect(parseKey('Shift+Tab')).toMatchObject({ key: 'Tab', keyCode: 9, modifiers: 8 });
    expect(parseKey('Enter')).toMatchObject({ key: 'Enter', keyCode: 13, text: '\r' });
    expect(parseKey('Space')).toMatchObject({ key: ' ', code: 'Space', keyCode: 32, text: ' ' });
    expect(parseKey('a')).toMatchObject({ key: 'a', code: 'KeyA', keyCode: 65, text: 'a' });
    expect(parseKey('Shift+a')).toMatchObject({ key: 'A', text: 'A', modifiers: 8 });
    expect(parseKey('7')).toMatchObject({ key: '7', code: 'Digit7', keyCode: 55, text: '7' });
    expect(parseKey('+')).toMatchObject({ key: '+', text: '+', modifiers: 0 });
    expect(parseKey('Control+a')).toMatchObject({ key: 'a', modifiers: 2 });
    expect(parseKey('Control+a').text).toBeUndefined();
    expect(parseKey('Control+Shift+Meta+Alt+ArrowDown')).toMatchObject({
      keyCode: 40,
      modifiers: 15,
    });
  });

  it('rejects keys and modifiers it does not know, naming the choices', () => {
    expect(() => parseKey('Return')).toThrow(/Unknown key "Return".*Enter/);
    expect(() => parseKey('Ctrl+a')).toThrow(/Unknown modifier "Ctrl".*Control/);
  });
});

describe('pageHelpers', () => {
  // jsdom does no layout, so every connected element counts as laid out here.
  const laidOut = () =>
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function rects() {
      return this.hidden || this.closest('[hidden]') ? [] : [{}];
    });

  it('finds elements by accessible role and name', () => {
    laidOut();
    document.body.innerHTML = `
      <h2>Inbox</h2>
      <a href="/x">Open  thread</a><a>Not a link</a>
      <button>Send</button><button aria-label="Close panel">x</button>
      <button aria-labelledby="t1 t2">ignored</button><span id="t1">Archive</span><span id="t2">all</span>
      <div role="button">Custom</div>
      <label for="q">Search mail</label><input id="q" type="search" />
      <label>Note <textarea></textarea></label>
      <input placeholder="Your name" /><input type="checkbox" aria-label="Done" />
      <input type="submit" value="Go" /><select aria-label="Folder"><option>One</option></select>
      <img alt="Logo" /><img alt="" /><button hidden>Hidden</button>`;
    const helpers = pageHelpers();
    const names = (target) => helpers.findAll(target).map((el) => helpers.nameOf(el));
    expect(names({ role: 'button' })).toEqual([
      'Send',
      'Close panel',
      'Archive all',
      'Custom',
      'Go',
    ]);
    expect(names({ role: 'button', name: 'Close panel' })).toEqual(['Close panel']);
    expect(names({ role: 'button', name: 'Close' })).toEqual([]);
    expect(names({ role: 'button', name: 'Close', exact: false })).toEqual(['Close panel']);
    expect(names({ role: 'button', nameSource: '^(send|go)$', nameFlags: 'i' })).toEqual([
      'Send',
      'Go',
    ]);
    expect(names({ role: 'link' })).toEqual(['Open thread']);
    expect(names({ role: 'heading', name: 'Inbox' })).toEqual(['Inbox']);
    expect(names({ role: 'searchbox' })).toEqual(['Search mail']);
    expect(names({ role: 'textbox' })).toEqual(['Note', 'Your name']);
    expect(names({ role: 'checkbox' })).toEqual(['Done']);
    expect(names({ role: 'combobox' })).toEqual(['Folder']);
    expect(names({ role: 'img' })).toEqual(['Logo']);
    expect(helpers.findAll('button').length).toBe(3);
    expect(helpers.findAll({ role: 'button', name: 'Hidden' })).toEqual([]);
  });

  it('lists the elements Tab should reach, once per radio group', () => {
    laidOut();
    document.body.innerHTML = `
      <a href="/x">Link</a><button>Go</button><button disabled>Off</button>
      <input type="hidden" /><input aria-label="Name" />
      <input type="radio" name="plan" aria-label="A" /><input type="radio" name="plan" aria-label="B" />
      <div tabindex="0">Row</div><div tabindex="-1">Skipped</div>
      <div inert><button>Inert</button></div><button hidden>Hidden</button>`;
    const helpers = pageHelpers();
    expect(helpers.tabStops().map((stop) => stop.description)).toEqual([
      '<a> role=link "Link"',
      '<button> role=button "Go"',
      '<input> role=textbox "Name"',
      '<input> role=radio "A"',
      '<div> "Row"',
    ]);
    document.querySelector('[aria-label="B"]').focus();
    expect(helpers.activeStop().id).toBe('radio:plan');
    expect(helpers.editable().isField).toBe(false);
    document.querySelector('[aria-label="Name"]').focus();
    expect(helpers.editable()).toEqual({
      isField: true,
      description: '<input> role=textbox "Name"',
    });
  });
});
