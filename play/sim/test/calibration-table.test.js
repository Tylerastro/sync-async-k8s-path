// The table the page shows must be what the engine computes today.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REPORT_ROWS, REPORT_SEEDS, simulateReport } from '../calibration-report.js';
import { SIMULATED } from '../calibration-table.js';

test('calibration-table.js is up to date (if not: node play/sim/write-calibration-table.js)', () => {
  assert.deepEqual(Object.keys(SIMULATED), REPORT_ROWS.map((row) => `${row.id}.${row.key}`));
  for (const id of new Set(REPORT_ROWS.map((row) => row.id))) {
    for (const [key, [value]] of Object.entries(simulateReport(id, REPORT_SEEDS.slice(0, 1)))) {
      assert.ok(Math.abs(value - SIMULATED[key][0]) <= 0.01 * value, `${key}: ${value}, table ${SIMULATED[key][0]}`);
    }
  }
});

test('every compared number further than 15% from the lab has a gap text', () => {
  for (const row of REPORT_ROWS) {
    const values = SIMULATED[`${row.id}.${row.key}`];
    const lab = [row.measured].flat();
    const off = values.reduce((a, b) => a + b) / values.length / (lab.reduce((a, b) => a + b) / lab.length) - 1;
    if (Math.abs(off) > 0.15) assert.ok(row.gaps.length > 0, `${row.id}.${row.key}: ${(off * 100).toFixed(0)}%`);
  }
});
