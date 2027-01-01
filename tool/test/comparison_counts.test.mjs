// Keep live React claims tied to this checkout. Other repositories and past experiments
// are pinned receipts: these checks prevent transcription drift, not a remote re-audit.
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const text = read('docs/comparison.doc.jsonl');
const records = text
  .trimEnd()
  .split('\n')
  .map((line) => JSON.parse(line));
const table = (heading) => {
  const start = records.findIndex(
    (record) => record.type === 'columns' && record.cells[0].trim() === heading,
  );
  expect(start, heading).toBeGreaterThanOrEqual(0);
  expect(records[start + 1].type).toBe('alignment');
  const rows = [];
  for (let i = start + 2; records[i]?.type === 'row'; i += 1) {
    rows.push(records[i].cells.map((cell) => cell.trim()));
  }
  return Object.fromEntries(rows.map(([label, ...values]) => [label, values]));
};
const lines = (name) =>
  readdirSync(new URL(`packages/${name}/src/`, root), { recursive: true })
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
    .reduce((sum, file) => {
      const content = read(`packages/${name}/src/${file}`);
      return sum + content.split('\n').length - Number(content.endsWith('\n') || !content);
    }, 0);
const number = (cell) => Number(cell.replaceAll(',', ''));

it('comparison reports actual React source counts and locked versions', () => {
  const facts = table('Source or tool');
  const core = lines('core');
  const ui = lines('ui');
  for (const [label, count] of Object.entries({
    'Core source lines': core,
    'UI source lines': ui,
    'Total package source lines': core + ui,
  })) {
    expect(number(facts[label][0]), label).toBe(count);
  }
  const lock = JSON.parse(read('package-lock.json'));
  for (const [label, name] of Object.entries({
    React: 'react',
    'React DOM': 'react-dom',
    TypeScript: 'typescript',
    Vite: 'vite',
    'Vite React plugin': '@vitejs/plugin-react',
    Vitest: 'vitest',
    'React Compiler Babel plugin': 'babel-plugin-react-compiler',
  })) {
    expect(facts[label][0], label).toBe(lock.packages[`node_modules/${name}`].version);
  }
  const compilerOptions = JSON.parse(read('tsconfig.base.json')).compilerOptions;
  expect(compilerOptions.strict).toBe(true);
  expect(compilerOptions.noUncheckedIndexedAccess).toBe(true);
  expect(read('example/vite.config.ts')).toContain("'babel-plugin-react-compiler'");
});

it('pinned vanilla comparison reports the recorded revision and source counts', () => {
  // Measured locally at the linked vanilla commit, using the same physical-line definition.
  expect(text).toContain('/tree/7587a01001d11cd936758241ceba8b48bc11eeee');
  expect(table('Pinned vanilla source')).toEqual({
    'Core source lines': ['523'],
    'DOM source lines': ['886'],
    'UI source lines': ['1,096'],
    'Total package source lines': ['2,505'],
  });
});

it('historical benchmark tables match the pinned receipts, not current builds', () => {
  expect(text).toContain('/blob/2703df060206841d786820cbe613f3403002241f/projects/');
  expect(text).toContain('/blob/3d2f628a8a3f5b03d7c373d5c538bdc12e09bbf5/projects/');
  expect(table('Historical gate')).toEqual({
    'Build checks': ['66'],
    'First change checks': ['84'],
    'Second change checks': ['94'],
    'Vanilla chains passed': ['4/4'],
    'React chains passed': ['4/4'],
  });
  expect(table('Measure')).toEqual({
    'Output tokens': ['64,226', '71,654'],
    'Total processed tokens': ['1,329,492', '1,815,902'],
    'Lines added': ['1,307', '1,729'],
    'Agent working seconds': ['944.0', '942.6'],
    'Agent cost (USD)': ['1.51', '1.65'],
    'JavaScript, gzip bytes': ['10,708', '76,404'],
    'JavaScript, raw bytes': ['27,346', '244,516'],
    'Total gzip bytes': ['14,044', '79,392'],
    'Cold ready (ms)': ['143.4', '199.2'],
    'Typing delay p75 (ms)': ['29.8', '29.5'],
    'Typing delay p95 (ms)': ['32.9', '33.2'],
    'JS heap (MB)': ['3.10', '4.37'],
    'Event listeners': ['32', '246'],
    'DOM nodes': ['371', '344'],
  });
  expect(text).toContain(
    '/blob/4b19454a27344829a5a9e1be491a31977ed2cd09/projects/ui_default_bench/stage2/pilots/unbundled/',
  );
  expect(table('Offline gzip size reference')).toEqual({
    'JavaScript, median KB': ['32.6', '76.4'],
  });
  expect(table('Pilot measure')).toEqual({
    'Timing runs': ['12', '12'],
    'Cold ready, median ms': ['160.5', '210.9'],
    'Typing p75, median ms': ['29.4', '29.7'],
  });
});
