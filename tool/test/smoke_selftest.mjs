// Proves that tool/smoke_browser.mjs fails when it should. Each case is a tiny built "site" with
// one fault (or none), checked with the same code path the real smoke check uses. It needs a
// browser, so it runs in the full gate (tool/check.sh) and not under vitest.
//
//   node tool/test/smoke_selftest.mjs
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserOrSkip, launchBrowser, smokeSite } from '../smoke_browser.mjs';

const page = (body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Case</title></head><body>${body}</body></html>`;

const form = `
  <h1>Sign up</h1>
  <a href="#top">Skip</a>
  <label>Name <input id="name" /></label>
  <label><input type="radio" name="plan" value="a" /> Plan A</label>
  <label><input type="radio" name="plan" value="b" /> Plan B</label>
  <button id="save" disabled>Save</button>
  <button aria-label="Close panel">x</button>
  <p id="out"></p>
  <button hidden>Never shown</button>
  <script>
    const name = document.getElementById('name');
    const save = document.getElementById('save');
    name.addEventListener('input', () => { save.disabled = name.value === ''; });
    save.addEventListener('click', () => { document.getElementById('out').textContent = 'Saved ' + name.value; });
    name.addEventListener('keydown', (event) => { if (event.key === 'Escape') name.value = ''; });
  </script>`;

/** `fails` is a pattern the error must match; without it the case must pass. */
const cases = [
  { name: 'clean page passes', html: page(form) },
  {
    name: 'driver: role and name targets, typing, keys and waiting',
    html: page(form),
    appSmoke: async (driver, { viewport }) => {
      if (driver.viewport !== viewport) throw new Error('viewport was not passed through');
      await driver.click({ role: 'textbox', name: 'Name' });
      await driver.type('Ada');
      await driver.click({ role: 'button', name: /^save$/i });
      await driver.waitFor((wanted) => document.getElementById('out').textContent === wanted, {
        args: ['Saved Ada'],
        label: 'the saved message',
      });
      await driver.focus({ role: 'textbox', name: 'Na', exact: false });
      await driver.press('Escape');
      const value = await driver.evaluate((id) => document.getElementById(id).value, 'name');
      if (value !== '') throw new Error(`Escape should have cleared the field, got "${value}"`);
      await driver.type('x');
      await driver.press('Shift+Tab');
      const active = await driver.evaluate(() => document.activeElement.textContent);
      if (active !== 'Skip') throw new Error(`Shift+Tab should reach the link, got "${active}"`);
      await driver.click({ role: 'button', name: 'Close panel' });
      if (!(await driver.text()).includes('Saved Ada')) throw new Error('text() lost the message');
      await driver.reload();
      if ((await driver.text()).includes('Saved Ada')) throw new Error('reload did not reload');
    },
  },
  {
    name: 'driver: a disabled button cannot be clicked',
    html: page(form),
    appSmoke: (driver) => driver.click({ role: 'button', name: 'Save' }, { timeout: 300 }),
    fails: /app steps\] Could not click button named "Save".*it is disabled/s,
  },
  {
    name: 'driver: a missing target is reported with the visible text',
    html: page(form),
    appSmoke: (driver) => driver.click({ role: 'button', name: 'Never shown' }, { timeout: 300 }),
    fails: /nothing visible matches.*Sign up/s,
  },
  {
    name: 'driver: a covered element cannot be clicked',
    html: page(
      `<button>Under</button><div id="veil" style="position:fixed;inset:0;background:#fff8">veil</div>`,
    ),
    appSmoke: (driver) => driver.click({ role: 'button', name: 'Under' }, { timeout: 300 }),
    fails: /it is covered by <div#veil>/,
  },
  {
    name: 'driver: typing with no field focused',
    html: page(form),
    appSmoke: (driver) => driver.type('lost'),
    fails: /Cannot type: nothing has focus/,
  },
  {
    name: 'driver: waitFor times out',
    html: page(form),
    appSmoke: (driver) => driver.waitFor(() => false, { timeout: 200, label: 'never' }),
    fails: /Timed out after 200 ms waiting for: never/,
  },
  {
    name: 'app steps that throw fail the check',
    html: page(form),
    appSmoke: async () => {
      throw new Error('step said no');
    },
    fails: /app steps\] step said no/,
  },
  {
    name: 'an error logged during app steps fails the check',
    html: page(form),
    appSmoke: (driver) => driver.evaluate(() => console.error('late failure')),
    fails: /app steps\].*Console error: late failure/s,
  },
  {
    name: 'console error',
    html: page(`<p>Hello</p><script>console.error('boom', 42)</script>`),
    fails: /general checks\].*Console error: boom 42/s,
  },
  {
    name: 'uncaught exception',
    html: page(`<p>Hello</p><script>throw new Error('kaput')</script>`),
    fails: /Uncaught exception: Error: kaput/,
  },
  {
    name: 'unhandled promise rejection',
    html: page(`<p>Hello</p><script>Promise.reject(new Error('dropped'))</script>`),
    fails: /Uncaught exception: .*dropped/,
  },
  {
    name: 'request for a file that is missing',
    html: page(`<p>Hello</p><img alt="" src="missing.png" />`),
    fails: /HTTP 404: .*missing\.png/,
  },
  {
    name: 'request to another server',
    // Port 9 on this machine: nothing leaves it, and it still counts as another server.
    html: page(`<p>Hello</p><script>fetch('http://127.0.0.1:9/data').catch(() => {})</script>`),
    fails: /Request to another server: http:\/\/127\.0\.0\.1:9\/data/,
  },
  {
    name: 'horizontal overflow on the phone only',
    html: page(`<p>Hello</p><div id="wide" style="width:700px">wide</div>`),
    fails:
      /\[phone 390x844, general checks\] Horizontal overflow.*70\dpx wide in a 390px viewport.*<div#wide>/s,
  },
  {
    name: 'blank page',
    html: page(`<div id="root"></div>`),
    fails: /the app to show anything at all/,
  },
  {
    name: 'a field that swallows Tab',
    html: page(
      `<button>One</button><textarea id="trap"></textarea><button>Two</button><script>document.getElementById('trap').addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); })</script>`,
    ),
    fails: /Keyboard focus is stuck: pressing Tab on <textarea#trap>/,
  },
  {
    name: 'a button Tab can never reach',
    html: page(
      `<button id="a">A</button><button id="b">B</button><button id="c">C</button><script>document.getElementById('b').addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); document.getElementById('a').focus(); } })</script>`,
    ),
    fails: /Tab never reached 1 visible focusable element\(s\): <button#c>/,
  },
  {
    name: 'app steps that only look at the page',
    html: page('<button>Save</button>'),
    appSmoke: (driver) => driver.waitFor(() => document.querySelector('button') !== null),
    fails: /never clicked, pressed a key or typed/,
  },
  {
    name: 'a page with nothing focusable passes',
    html: page(`<h1>Read only</h1><p>Nothing to press here.</p>`),
  },
];

async function main() {
  const browser = await browserOrSkip('Smoke self-test');
  if (!browser) return;
  const work = mkdtempSync(join(tmpdir(), 'starter-smoke-selftest-'));
  const { cdp, close } = await launchBrowser(browser.path);
  const wrong = [];
  try {
    for (const [index, test] of cases.entries()) {
      const distDir = join(work, String(index));
      mkdirSync(distDir);
      writeFileSync(join(distDir, 'index.html'), test.html);
      let error = null;
      try {
        await smokeSite(cdp, { distDir, appSmoke: test.appSmoke ?? null, contentTimeout: 500 });
      } catch (caught) {
        error = caught;
      }
      const problem = test.fails
        ? error === null
          ? `expected a failure matching ${test.fails}, but the check passed`
          : test.fails.test(error.message)
            ? null
            : `expected a failure matching ${test.fails}, got:\n${error.message}`
        : error === null
          ? null
          : `expected a pass, got:\n${error.message}`;
      console.log(`  ${problem ? 'WRONG' : 'ok   '} ${test.name}`);
      if (problem) wrong.push(`${test.name}: ${problem}`);
    }
  } finally {
    await close();
    rmSync(work, { recursive: true, force: true });
  }
  if (wrong.length > 0)
    throw new Error(
      `${wrong.length} of ${cases.length} cases behaved wrongly:\n${wrong.join('\n\n')}`,
    );
  console.log(
    `Smoke self-test passed: ${cases.length} cases, each failing or passing as it should.`,
  );
}

main().catch((err) => {
  console.error(`Smoke self-test FAILED: ${err.message}`);
  process.exit(1);
});
