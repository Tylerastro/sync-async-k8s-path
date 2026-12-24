/** Reads the result tables of labs/<lab>/README.md, so that a test can say which row and column a 實測 number is from. */
import { readFileSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);
const split = (line) => line.slice(1, line.lastIndexOf('|')).split('|').map((cell) => cell.trim());

/** @returns {{ header: string[], rows: string[][] }[]} An empty first cell repeats the one above it. */
export function readTables(source) {
  const tables = [];
  let table = null;
  for (const line of readFileSync(new URL(source, root), 'utf8').split('\n')) {
    if (!line.startsWith('|')) table = null;
    else if (!table) tables.push(table = { header: split(line), rows: [] });
    else if (!/^\|[\s:|-]+$/.test(line)) {
      const cells = split(line);
      if (cells[0] === '') cells[0] = table.rows.at(-1)?.[0] ?? '';
      table.rows.push(cells);
    }
  }
  return tables;
}

/** Every number of a cell in order. Seconds become milliseconds when the column is a latency. */
export function numbers(cell, { latency = false } = {}) {
  const plain = cell.replaceAll('*', '').replace(/(\d),(?=\d{3})/g, '$1');
  return [...plain.matchAll(/(\d+(?:\.\d+)?)( s\b)?/g)].map(([, n, seconds]) => Math.round(Number(n) * (latency && seconds ? 1000 : 1) * 1e6) / 1e6);
}

/** Numbers of the cell in the row whose first cells start with `row` (or equal it, if one does) and the column whose title starts with `column`. */
export function readCell(source, { row, column }) {
  const starts = (cell, text) => (cell ?? '').replaceAll('*', '').startsWith(text);
  const found = readTables(source).flatMap(({ header, rows }) => {
    const at = header.findIndex((title) => starts(title, column));
    if (at < 0) return [];
    const exact = rows.filter((cells) => row.every((text, i) => cells[i] === text));
    return (exact.length > 0 ? exact : rows.filter((cells) => row.every((text, i) => starts(cells[i], text)))).map((cells) => cells[at]);
  });
  if (found.length !== 1) throw new Error(`${source}: ${found.length} cells for row ${row.join(' / ')}, column ${column}`);
  return numbers(found[0], { latency: /p\d\d$|延遲|時間/.test(column.replace(/（.*/, '')) });
}
