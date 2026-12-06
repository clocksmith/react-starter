// This app's own browser smoke steps. tool/smoke_browser.mjs runs the checks every app needs
// (clean load, no horizontal overflow, Tab order) and then calls this function once per viewport,
// on a freshly loaded page with empty storage. The `page` driver is described at the top of
// tool/smoke_browser.mjs. Replace these steps when you replace the example app. The steps must
// operate the app: drive each thing a person can do at least once and check what the page shows.
//
// Steps for the starter's task example: sign in by keyboard, complete a task by keyboard, then
// switch accounts while a completion is still in flight and check nothing leaks across.

const button = (name) => ({ role: 'button', name, exact: false });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export default async function smoke(page) {
  const sees = (text) =>
    page.waitFor((wanted) => document.body.innerText.includes(wanted), {
      label: `"${text}" on screen`,
      args: [text],
    });

  // A new page replaces the control that was pressed. Focus must land on the new page's title,
  // not fall back to the document, or a keyboard or screen-reader user loses their place.
  const focusOnTitle = (title) =>
    page.waitFor(
      (wanted) =>
        document.activeElement?.tagName === 'H1' && document.activeElement.textContent === wanted,
      { label: `keyboard focus on the page title "${title}"`, args: [title], timeout: 3000 },
    );

  await sees('Choose your workspace');
  await page.expectNoOverflow('sign-in');

  // Sign in to account A with the keyboard.
  await page.focus(button('Use account A'));
  await page.press('Enter');
  await sees('A: Plan the first release');
  await focusOnTitle('Tasks');
  await page.expectNoOverflow('account A task list');

  // Open the first task, write a note, Tab to the Complete button and press Enter.
  await page.focus(button('A: Plan the first release'));
  await page.press('Space');
  await focusOnTitle('Task details');
  await page.focus('textarea');
  await page.expectNoOverflow('account A task detail');
  await page.type('Browser keyboard note');
  await page.waitFor(
    () => {
      const complete = [...document.querySelectorAll('button')].find((candidate) =>
        candidate.textContent?.includes('Complete task'),
      );
      return Boolean(complete && !complete.disabled);
    },
    { label: 'an enabled Complete task button' },
  );
  await page.press('Tab');
  const focused = await page.evaluate(() => document.activeElement?.outerHTML ?? 'nothing');
  if (!focused.includes('Complete task'))
    throw new Error(`Expected Tab from the note field to reach Complete task, got: ${focused}`);
  await page.press('Enter');
  await sees('Completed');

  // Back to the list, open the second task and start a completion.
  await page.click(button('Back to tasks'));
  await focusOnTitle('Tasks');
  await page.click(button('A: Review the checklist'));
  await page.focus('textarea');
  await page.type('Inflight private draft A');

  // Switch to account B in the same tick, while that completion is still in flight.
  await page.evaluate(() => {
    const find = (label) =>
      [...document.querySelectorAll('button')].find((candidate) =>
        candidate.textContent?.includes(label),
      );
    find('Complete task').click();
    find('Use account B').click();
  });
  await sees('B: Plan the first release');
  await pause(150);
  await page.expectNoOverflow('account B task list');

  const visible = await page.text();
  if (visible.includes('Inflight private draft A') || visible.includes('A: '))
    throw new Error(`Account A state leaked into account B:\n${visible}`);
}
