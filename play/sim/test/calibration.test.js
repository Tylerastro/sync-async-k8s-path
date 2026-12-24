// The simulator against the labs. One global parameter set; each run is the mean of seeds 1-3, because whether
// requests bunch up depends on the seed (the labs themselves ran each setting once).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { MEASURED, MODEL_GAPS, runScenario, SCENARIOS } from '../index.js';

const SEEDS = [1, 2, 3];
const TOLERANCE = 0.15;
const cache = new Map();

function runs(id) {
  if (!cache.has(id)) {
    const { config, seconds } = SCENARIOS[id];
    cache.set(id, SEEDS.map((seed) => {
      const { sim, ...result } = runScenario(config, seconds, { seed });
      return result;
    }));
  }
  return cache.get(id);
}
const mean = (id, pick) => runs(id).reduce((sum, r) => sum + pick(r), 0) / SEEDS.length;
const rps = (id) => mean(id, (r) => r.rps);
const within = (actual, expected, tolerance, what) =>
  assert.ok(
    Math.abs(actual / expected - 1) <= tolerance,
    `${what}: simulated ${actual.toFixed(1)}, measured ${expected} (${((actual / expected - 1) * 100).toFixed(1)}%)`,
  );

describe('headline RPS within 15% of the labs', () => {
  for (const [id, { measured }] of Object.entries(SCENARIOS)) {
    if (measured.rps) test(id, () => within(rps(id), measured.rps, TOLERANCE, id));
    if (measured.peakOkRps) test(`${id} peak`, () => within(mean(id, (r) => r.peakOkRps), measured.peakOkRps, TOLERANCE, id));
  }
});

describe('A1 / A2: what the load generator measures', () => {
  test("RPS follows Little's Law, not the number of users", () => {
    for (const users of [10, 50, 100]) {
      const [r] = runs(`a1_users${users}`);
      within(r.rps, users / (r.avgMs / 1000 + 2), 0.06, `${users} users`);
    }
  });
  test('the attacker is the bottleneck until it gets four processes', () => {
    const [http] = runs('a2_http');
    const [fast] = runs('a2_fast');
    const [p4] = runs('a2_fast_p4');
    assert.ok(http.attackerCpuPct > 95 && http.cpuSteadyPct < 50);
    assert.ok(fast.attackerCpuPct > 95 && fast.cpuSteadyPct < 90);
    assert.ok(p4.attackerCpuPct < 200 && p4.cpuSteadyPct > 95);
    within(fast.rps / http.rps, 4.2, 0.1, 'FastHttpUser / HttpUser');
  });
});

describe('A3: one blocking call freezes the process', () => {
  test('time.sleep: low CPU, one request per second, /healthz times out', () => {
    const [r] = runs('a3_sync_sleep');
    assert.ok(r.cpuPct < 5);
    within(r.p95Ms, 22000, 0.2, 'p95');
    assert.ok(r.probe.failures >= 4 && r.probe.requests <= 7);
    assert.ok(Math.max(...r.buckets.map((b) => b.loopLagMs)) > 4000);
  });
  test('await asyncio.sleep: /healthz stays healthy', () => {
    const [r] = runs('a3_async_sleep');
    assert.equal(r.probe.failures, 0);
    assert.ok(r.probe.requests >= 55 && r.probe.p95Ms < 50);
  });
  test('CPU work: the loop is stuck and the core is full', () => {
    const [r] = runs('a3_cpu');
    assert.ok(r.cpuPct > 90);
    within(r.p95Ms, 1700, 0.15, 'p95');
    assert.ok(r.probe.p50Ms > 1000);
  });
});

describe('A4 / A6: sync against async', () => {
  test('sync peaks at 50-100 users and never gains more; async keeps growing to 200', () => {
    assert.ok(rps('a4_sync_u400') < rps('a4_sync_u50'));
    assert.ok(rps('a4_sync_u200') < rps('a4_sync_u50'));
    assert.ok(rps('a4_async_u50') < rps('a4_async_u100'));
    assert.ok(rps('a4_async_u100') < rps('a4_async_u200'));
    assert.ok(rps('a4_async_u400') < rps('a4_async_u200'));
  });
  test('async leads by about 1.8x at 200 and 400 users', () => {
    within(rps('a4_async_u200') / rps('a4_sync_u200'), 1.84, 0.15, '200 users');
    within(rps('a4_async_u400') / rps('a4_sync_u400'), 1.9, 0.15, '400 users');
  });
  test('p95 of sync roughly doubles with the number of users', () => {
    const p95 = [50, 100, 200, 400].map((u) => mean(`a4_sync_u${u}`, (r) => r.p95Ms));
    for (let i = 1; i < p95.length; i++) assert.ok(p95[i] > 1.6 * p95[i - 1], p95.map(Math.round).join(' -> '));
  });
  test('threadpool 160 lets sync catch up; async does not care about the threadpool', () => {
    const sync = [20, 40, 80, 160].map((n) => rps(`a6_sync_tp${n}`));
    for (let i = 1; i < sync.length; i++) assert.ok(sync[i] > 1.1 * sync[i - 1]);
    within(sync[3] / rps('a6_async_tp160'), 1, 0.15, 'sync / async at 160');
    assert.ok(rps('a6_async_tp40') > 1.6 * sync[1]);
    assert.equal(rps('a6_async_tp20'), rps('a6_async_tp160'));
  });
  test('both hit the same wall of one core', () => {
    for (const id of ['a6_sync_tp160', 'a6_async_tp160', 'a5_async_pool100']) assert.ok(mean(id, (r) => r.cpuPct) <= 100.5);
    assert.ok(mean('a6_sync_tp160', (r) => r.cpuSteadyPct) > 95);
  });
});

describe('A5 / A7: pool and CPU', () => {
  test('with a small pool sync equals async, latency is high and CPU is low', () => {
    within(rps('a5_async_pool10') / rps('a5_sync_pool10'), 1, 0.15, 'pool 10');
    within(rps('a5_async_pool20') / rps('a5_sync_pool20'), 1, 0.15, 'pool 20');
    assert.ok(mean('a5_async_pool10', (r) => r.p95Ms) > 1000);
    assert.ok(mean('a5_async_pool10', (r) => r.cpuPct) < 45);
  });
  test('async only pulls ahead once the pool passes the threadpool; the last doubling buys little', () => {
    assert.ok(rps('a5_async_pool50') > 1.2 * rps('a5_sync_pool50'));
    assert.ok(rps('a5_async_pool100') > 1.3 * rps('a5_sync_pool100'));
    assert.ok(rps('a5_async_pool100') < 1.2 * rps('a5_async_pool50'));
    within(rps('a5_sync_pool100') / rps('a5_sync_pool50'), 1, 0.05, 'sync pool 50 -> 100');
  });
  test('row-to-object cost halves async and barely touches sync', () => {
    const [raw, core, orm] = ['raw', 'core', 'orm'].map((l) => rps(`a7_async_${l}`));
    assert.ok(raw > core && core > orm);
    assert.ok(orm / raw > 0.4 && orm / raw < 0.56);
    assert.ok(rps('a7_sync_orm') / rps('a7_sync_raw') > 0.78);
    assert.ok(mean('a7_async_orm', (r) => r.cpuPct) < 80, 'queueing starts before the core is full');
    assert.ok(raw / rps('a7_sync_raw') > 2 && orm / rps('a7_sync_orm') < 1.5);
  });
});

describe('A8: step load to 5,000 users', () => {
  const firstBucket = (r, predicate) => r.buckets.find(predicate);
  test('async survives, very slowly, with pool timeouts at the end', () => {
    for (const r of runs('a8_async')) {
      const slow = firstBucket(r, (b) => b.p95WindowMs > 1000);
      const full = firstBucket(r, (b) => b.memoryMiB >= 255);
      assert.ok(Math.abs(slow.t - MEASURED.a8_async.p95Over1sAtSecond) <= 4, `p95 > 1 s at ${slow.t}`);
      assert.ok(Math.abs(full.t - MEASURED.a8_async.memoryLimitAtSecond) <= 4, `memory full at ${full.t}`);
      assert.equal(r.events.filter((e) => e.type === 'oom').length, 0);
      assert.deepEqual(Object.keys(r.failuresByType), ['http_500_pool_timeout']);
      assert.ok(r.failures > 300 && r.failures < 1000);
      assert.ok(r.buckets.at(-1).rps > 0);
    }
  });
  test('sync hits the memory limit first, dies, and everything afterwards fails', () => {
    for (const r of runs('a8_sync')) {
      const slow = firstBucket(r, (b) => b.p95WindowMs > 1000);
      const full = firstBucket(r, (b) => b.memoryMiB >= 255);
      const oom = r.events.find((e) => e.type === 'oom');
      assert.ok(Math.abs(slow.t - MEASURED.a8_sync.p95Over1sAtSecond) <= 5 && slow.users <= 1000);
      assert.ok(Math.abs(full.t - MEASURED.a8_sync.memoryLimitAtSecond) <= 4);
      assert.ok(oom.t / 1000 > 185 && oom.t / 1000 < 210, `gone at ${oom.t / 1000}`);
      assert.equal(r.buckets.at(-1).rps, 0);
      within((100 * r.failures) / r.requests, MEASURED.a8_sync.failurePct, 0.2, 'failure %');
    }
  });
  test('1,000 users: async absorbs the load, sync is stuck behind 40 threads with CPU to spare', () => {
    const steady = (r) => r.buckets.filter((b) => b.t > 145 && b.t <= 180);
    const avg = (list, key) => list.reduce((s, b) => s + b[key], 0) / list.length;
    const [async_] = runs('a8_async');
    const [sync] = runs('a8_sync');
    within(avg(steady(async_), 'rps'), 477, 0.05, 'async RPS');
    assert.ok(avg(steady(async_), 'p95WindowMs') < 250);
    within(avg(steady(sync), 'rps'), 384, 0.1, 'sync RPS');
    assert.ok(avg(steady(sync), 'p95WindowMs') > 800);
    assert.ok(avg(steady(sync), 'cpuPct') < 90);
  });
});

test('every MEASURED number appears in its source file', () => {
  const root = new URL('../../../', import.meta.url);
  const forms = (n) => {
    const plain = String(n);
    const list = [plain, n.toFixed(2), n.toLocaleString('en-US')];
    if (n >= 1000 && n % 1000 === 0) list.push(`${n / 1000} s`, `${n / 1000} 秒`);
    return list;
  };
  for (const [id, run] of Object.entries(MEASURED)) {
    const text = readFileSync(new URL(run.source, root), 'utf8');
    for (const [key, value] of Object.entries(run)) {
      for (const n of [value].flat()) {
        if (typeof n !== 'number') continue;
        const found = forms(n).some((f) => new RegExp(`(?<![\\d.,])${f.replaceAll('.', '\\.')}(?![\\d]|[.,]\\d)`).test(text));
        assert.ok(found, `${id}.${key} = ${n} not found in ${run.source}`);
      }
    }
  }
});

test('model gaps refer to runs that exist', () => {
  for (const gap of MODEL_GAPS) for (const id of gap.runs) assert.ok(SCENARIOS[id], `${gap.id}: ${id}`);
});
