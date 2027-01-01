import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

/** What the "Who may import what" table says for each layer. */
function documentedLayers(text, names) {
  const rows = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const record = JSON.parse(line);
    if (record.type !== 'row' || record.cells.length !== 3) continue;
    const [name, dependencies, allowed] = record.cells.map((cell) => cell.trim());
    if (!names.includes(name)) continue;
    const imports = dependencies === 'everything' ? names : dependencies.split(', ');
    // `react` (`a`, `b`) names a package, then the symbols the layer may take from it.
    const packages = [...allowed.replace(/\([^)]*\)/g, '').matchAll(/`([^`]+)`/g)];
    const symbols = /\(([^)]*)\)/.exec(allowed)?.[1] ?? '';
    rows.set(name, {
      imports: [...imports].sort(),
      packages: packages.map((match) => match[1]).sort(),
      symbols: [...symbols.matchAll(/`(\w+)`/g)].map((match) => match[1]).sort(),
    });
  }
  return rows;
}

it('the import table in docs/architecture.doc.jsonl matches tool/architecture.json', () => {
  const { layers } = JSON.parse(read('tool/architecture.json'));
  const names = Object.keys(layers);
  const rows = documentedLayers(read('docs/architecture.doc.jsonl'), names);
  expect([...rows.keys()].sort()).toEqual([...names].sort());
  for (const [name, layer] of Object.entries(layers)) {
    // The table says "hooks" for the hooks instead of naming each one.
    const symbols = (layer.reactSymbols ?? []).filter((symbol) => !/^use[A-Z]/.test(symbol));
    expect(rows.get(name), name).toEqual({
      imports: [...layer.dependsOn].sort(),
      packages: [...layer.packages].sort(),
      symbols: symbols.sort(),
    });
  }
});
