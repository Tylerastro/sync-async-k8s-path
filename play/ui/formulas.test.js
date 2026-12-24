import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MISSIONS } from '../missions/index.js';
import { runScenario, SCENARIOS } from '../sim/index.js';
import { FORMULAS } from './formulas.js';

const reading = (id, scenario, second) => {
  const { config, seconds } = SCENARIOS[scenario];
  const { sim, buckets } = runScenario(config, seconds, { seed: 1 });
  return FORMULAS[id].read({ bucket: buckets.find((b) => b.t === second) ?? buckets[buckets.length - 1], config: sim.config ?? config });
};
const result = (r) => Number(r.terms.find((t) => t.main).value.replaceAll(',', '').replace(/ .*/, ''));

describe('formulas', () => {
  it('every formula a mission names exists', () => {
    for (const { id, formula } of MISSIONS) if (formula) assert.ok(FORMULAS[formula], `${id}: ${formula}`);
  });

  it('Little’s Law gives the number of users back, with and without think time', () => {
    assert.ok(Math.abs(result(reading('little', 'a1_users100', 35)) - 100) <= 6);
    assert.ok(Math.abs(result(reading('little', 'a4_async_u200', 25)) - 200) <= 12);
  });

  it('the attacker’s ceiling is what one Locust process reaches', () => {
    const r = reading('sides', 'a2_http', 20);
    assert.ok(Math.abs(result(r) / 4829 - 1) < 0.05);
    assert.ok(r.note.includes('Locust 先滿'));
  });

  it('a connection is held longer than the query takes', () => {
    const r = reading('pool', 'a5_async_pool10', 20);
    const held = result(r);
    assert.ok(held > 50 && held < 90, String(held));
    assert.ok(r.note.includes('借光'));
  });

  it('RPS never exceeds the ceiling of one core', () => {
    const { config, seconds } = SCENARIOS.a7_async_orm;
    const { buckets } = runScenario(config, seconds, { seed: 1 });
    for (const bucket of buckets.slice(3)) assert.ok(result(FORMULAS.cpu.read({ bucket, config })) >= bucket.rps - 1);
  });

  it('demand outgrows what gets done during the step load', () => {
    const r = reading('demand', 'a8_sync', 170);
    assert.equal(result(r), 500);
    assert.ok(r.note.includes('積在靶機裡'));
  });

  it('says nothing before there is data', () => {
    const { sim } = runScenario(SCENARIOS.a7_async_orm.config, 1, { seed: 1 });
    const empty = { ...sim.metrics()[0], rps: 0, failRps: 0, rpsWindow: 0, users: 0 };
    for (const { read } of Object.values(FORMULAS)) assert.equal(read({ bucket: empty, config: sim.config ?? SCENARIOS.a7_async_orm.config }), null);
  });
});
