import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const isText = (content) => !content.includes('\0');
// Characters drawn as emoji by default, pictographs, and the selector that turns a symbol into one.
const EMOJI = /[\p{Emoji_Presentation}\u{1F000}-\u{1FAFF}\u{FE0F}]/u;

// A downloaded archive has no list of the project's own files, so there is nothing to read there.
it.skipIf(!existsSync(join(repo, '.git')))('no text file contains an emoji (AGENTS.md)', () => {
  expect(EMOJI.test('done \u2705')).toBe(true);
  expect(EMOJI.test('\u2713 \u2192 \u00a9')).toBe(false);
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: repo,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter((file) => file && existsSync(join(repo, file)));
  expect(files.length).toBeGreaterThan(50);
  const offenders = files.filter((file) => {
    const content = readFileSync(join(repo, file), 'utf8');
    return isText(content) && EMOJI.test(content);
  });
  expect(offenders).toEqual([]);
});
