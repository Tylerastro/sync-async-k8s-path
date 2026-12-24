// The Kubernetes layer against labs B1-B4 and C1-C3. One parameter set (K8S_MODEL) for every run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { C3_WINDOWS, K8S_MEASURED, K8S_MODEL_GAPS, K8S_SCENARIOS, measuredRps, runK8sScenario } from '../index.js';

const TOLERANCE = 0.15;
const cache = new Map();

/** Short runs: mean of seeds 1-3. The 150-450 s runs use fewer. */
function runs(id, seeds = K8S_SCENARIOS[id].seconds <= 60 ? [1, 2, 3] : [1, 2]) {
  if (!cache.has(id)) {
    const { config, seconds, timeline } = K8S_SCENARIOS[id];
    cache.set(id, seeds.map((seed) => {
      const { sim, ...result } = runK8sScenario(config, seconds, { seed, timeline });
      return { ...result, snapshot: sim.snapshot() };
    }));
  }
  return cache.get(id);
}
const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const mean = (id, pick) => average(runs(id).map(pick));
const rps = (id) => mean(id, (r) => r.rps);
const during = (r, from, to, key) => average(r.buckets.filter((b) => b.t > from && b.t <= to).map((b) => b[key]));
const count = (r, type) => r.events.filter((e) => e.type === type).length;
const failurePct = (r) => (100 * (r.failures + r.probe.failures)) / (r.requests + r.probe.requests);
const noReadyPct = (r) => 100 * average(r.buckets.map((b) => Math.max(0, 1 - b.podsReady)));
const within = (actual, expected, what, tolerance = TOLERANCE) =>
  assert.ok(
    Math.abs(actual / expected - 1) <= tolerance,
    `${what}: simulated ${actual.toFixed(1)}, measured ${expected} (${((actual / expected - 1) * 100).toFixed(1)}%)`,
  );

describe('Kubernetes: headline RPS within 15% of the labs', () => {
  for (const id of Object.keys(K8S_SCENARIOS)) {
    if (measuredRps(id)) test(id, () => within(rps(id), measuredRps(id), id));
  }
  for (const id of ['b4_rolling', 'b4_rolling_no_prestop', 'b4_recreate']) {
    test(`${id} before the rollout`, () => within(mean(id, (r) => during(r, 10, 30, 'rps')), K8S_MEASURED[id].okRpsBefore, id));
  }
  test('b4_deadlock', () => within(mean('b4_deadlock', (r) => during(r, 30, 120, 'rps')), K8S_MEASURED.b4_deadlock.okRps, 'deadlock'));
  for (const id of ['c3_fixed1', 'c3_fixed4', 'c3_hpa_pool5']) {
    test(`${id} at 1,000 / 2,000 / 3,000 users`, () => {
      C3_WINDOWS.forEach(([from, to], i) => {
        within(mean(id, (r) => during(r, from, to, 'rps')), K8S_MEASURED[id].okRpsAt[i], `${id} step ${i}`);
      });
    });
  }
});

describe('B2: CPU limit', () => {
  test('0.5 -> 1 core pays off, 1 -> 2 cores buys nothing, for async and sync', () => {
    for (const kind of ['async', 'sync']) {
      assert.ok(rps(`b2_${kind}_cpu1`) > 1.6 * rps(`b2_${kind}_cpu05`));
      within(rps(`b2_${kind}_cpu2`), rps(`b2_${kind}_cpu1`), kind, 0.05);
    }
  });
  test('0.5 core is throttled nearly every period, 1 core is not', () => {
    const throttled = (id) => runs(id)[0].snapshot.topology.containers[0].throttledPeriods / 300;
    assert.ok(throttled('b2_async_cpu05') > 0.9);
    assert.equal(throttled('b2_async_cpu1'), 0);
  });
});

describe('B3: probes against a blocked event loop', () => {
  test('liveness restarts the container again and again and saves nothing', () => {
    for (const r of runs('b3_liveness')) {
      assert.ok(count(r, 'restart') >= 3 && count(r, 'restart') <= 5);
      within(failurePct(r), K8S_MEASURED.b3_liveness.failurePct, 'failures', 0.2);
      within(r.requests - r.failures, K8S_MEASURED.b3_liveness.ok, 'completed');
      assert.ok(r.failuresByType.connection_reset > 0 && r.failuresByType.connection_refused > 0);
    }
    within(mean('b3_liveness', noReadyPct), K8S_MEASURED.b3_liveness.noReadyPct, 'no Ready Pod', 0.25);
  });
  test('without liveness the Pod stays NotReady for good, keep-alive connections still get served', () => {
    for (const r of runs('b3_no_liveness')) {
      const notReady = r.events.filter((e) => e.type === 'pod_not_ready');
      assert.equal(notReady.length, 1);
      assert.ok(notReady[0].t > 12000 && notReady[0].t < 18000);
      assert.equal(count(r, 'restart'), 0);
      within(noReadyPct(r), K8S_MEASURED.b3_no_liveness.noReadyPct, 'no Ready Pod', 0.05);
      within(r.requests - r.failures, K8S_MEASURED.b3_no_liveness.ok, 'completed', 0.05);
      within(failurePct(r), K8S_MEASURED.b3_no_liveness.failurePct, 'failures');
    }
  });
  test('either way about half of all requests fail, and liveness completes fewer', () => {
    assert.ok(Math.abs(mean('b3_liveness', failurePct) - mean('b3_no_liveness', failurePct)) < 15);
    assert.ok(mean('b3_liveness', (r) => r.requests - r.failures) < mean('b3_no_liveness', (r) => r.requests - r.failures));
  });
});

describe('B4: rolling out a new version', () => {
  const belowHalf = (r) => r.buckets.filter((b) => b.t > 30 && b.rps < 0.5 * during(r, 10, 30, 'rps')).length;
  const finishedAfter = (r) => r.events.find((e) => e.type === 'rollout_finished').ms / 1000;
  test('RollingUpdate + preStop: no failure, no dip, about 24 s', () => {
    for (const r of runs('b4_rolling')) {
      assert.equal(r.failures, 0);
      assert.equal(belowHalf(r), 0);
      within(during(r, 49, 95, 'rps'), during(r, 10, 30, 'rps'), 'after / before', 0.05);
      assert.ok(finishedAfter(r) > 18 && finishedAfter(r) < 30);
    }
  });
  test('without preStop: few failures, but some clients hang for a minute', () => {
    for (const r of runs('b4_rolling_no_prestop')) {
      assert.ok(r.failuresByType.connection_refused >= 45 && r.failuresByType.connection_refused <= 120);
      assert.ok(r.failuresByType.timeout >= 10 && r.failuresByType.timeout <= 35);
      assert.ok(during(r, 49, 95, 'rps') < 0.85 * during(r, 10, 30, 'rps'));
      assert.equal(belowHalf(r), 0);
      assert.ok(finishedAfter(r) < finishedAfter(runs('b4_rolling')[0]));
    }
  });
  test('Recreate: a gap of seconds without Pods is an outage of a minute for the clients', () => {
    for (const r of runs('b4_recreate')) {
      within(r.failures, K8S_MEASURED.b4_recreate.failures, 'failures');
      assert.equal(r.failuresByType.timeout, K8S_MEASURED.b4_recreate.timeouts);
      assert.ok(Math.abs(belowHalf(r) - K8S_MEASURED.b4_recreate.belowHalfSeconds) <= 3);
      const noPods = r.buckets.filter((b) => b.t > 30 && b.serviceEndpoints === 0).length;
      assert.ok(noPods >= 1 && noPods <= 8, `${noPods} s without an endpoint`);
    }
  });
  test('pool 50: the surge Pod never gets its connections, the rollout hangs, nobody notices', () => {
    for (const r of runs('b4_deadlock')) {
      assert.equal(r.failures, 0);
      assert.equal(count(r, 'rollout_finished'), 0);
      const deadline = r.events.find((e) => e.type === 'rollout_deadline_exceeded');
      assert.ok(Math.abs(deadline.t / 1000 - K8S_MEASURED.b4_deadlock.deadlineExceededAtSecond) <= 3);
      const { deployment, pods } = r.snapshot.topology;
      assert.equal(deployment.rollout.status, 'deadline_exceeded');
      assert.equal(deployment.updatedReady, 0);
      assert.equal(pods.filter((p) => p.ready).length, 2);
      assert.ok(pods.at(-1).restarts >= 3 && pods.at(-1).lastReason === 'startup_failed');
    }
  });
});

describe('C1: scaling out', () => {
  test('1 -> 4 Pods is almost linear; Pods and workers give the same throughput', () => {
    assert.ok(rps('c1_pods4') / rps('c1_pods1') > 3.6);
    within(rps('c1_workers2'), rps('c1_pods2'), 'two processes', 0.05);
    within(rps('c1_workers4'), rps('c1_pods4'), 'four processes', 0.05);
  });
  test('4 Pods x pool 30: three get their connections, no errors, less throughput', () => {
    for (const r of runs('c1_overflow')) {
      assert.equal(r.failures, 0);
      assert.equal(Math.max(...r.buckets.map((b) => b.podsReady)), 3);
      assert.equal(Math.max(...r.buckets.map((b) => b.dbConnections)), 180);
      assert.ok(r.rps < 0.9 * rps('c1_pods4'));
    }
  });
  test('a stuck Pod takes all its workers down; two Pods keep /healthz alive', () => {
    const probeOk = (r) => 1 - r.probe.failures / r.probe.requests;
    assert.ok(mean('c1_stuck_workers2', probeOk) < 0.25);
    assert.ok(mean('c1_stuck_pods2', probeOk) > 0.6);
    assert.ok(mean('c1_stuck_workers2', noReadyPct) > 2 * mean('c1_stuck_pods2', noReadyPct));
    assert.ok(mean('c1_stuck_workers2', failurePct) > mean('c1_stuck_pods2', failurePct));
  });
});

describe('C2: PgBouncer', () => {
  const connections = (id) => Math.max(...runs(id)[0].buckets.map((b) => b.dbConnections));
  test('PostgreSQL sees exactly the connections of the lab', () => {
    for (const id of Object.keys(K8S_SCENARIOS).filter((k) => k.startsWith('c2_'))) {
      assert.equal(connections(id), K8S_MEASURED[id].dbConnections, id);
      assert.equal(mean(id, (r) => r.failures), 0, id);
    }
  });
  test('clients queue in PgBouncer as in the lab', () => {
    const waiting = (id) => mean(id, (r) => during(r, 5, 28, 'pgbouncerWaiting'));
    assert.ok(waiting('c2_q_pgb20_pool50') > 2.5 * waiting('c2_q_pgb20'));
    within(waiting('c2_s_pgb20'), 55, 'waiting');
    assert.equal(Math.round(waiting('c2_s_pgb80')), 0);
  });
  test('held transactions: 20 server connections are the wall, 80 match the direct run', () => {
    within(rps('c2_s_pgb20') * 0.107, 20, "Little's Law");
    within(rps('c2_s_pgb80'), rps('c2_s_direct'), '80 servers', 0.05);
    assert.ok(rps('c2_s_pgb80') > 3 * rps('c2_s_pgb20'));
    assert.ok(rps('c2_q_pgb20_pool50') < rps('c2_q_pgb20'));
  });
});

describe('C3: step load, HPA and sticky connections', () => {
  const at = (id, step, key) => mean(id, (r) => during(r, ...C3_WINDOWS[step], key));
  test('one Pod collapses without OOM, four Pods absorb everything', () => {
    assert.ok(at('c3_fixed1', 2, 'rps') < at('c3_fixed1', 1, 'rps') && at('c3_fixed1', 1, 'rps') < at('c3_fixed1', 0, 'rps'));
    assert.ok(at('c3_fixed1', 1, 'p95WindowMs') > 4000);
    for (const r of runs('c3_fixed1')) {
      assert.equal(count(r, 'oom'), 0);
      within(r.peakMemoryMiB, K8S_MEASURED.c3_fixed1.peakMemoryMiB, 'memory', 0.1);
      assert.ok(r.failuresByType.http_500_pool_timeout > 0);
    }
    assert.ok(at('c3_fixed4', 2, 'p95WindowMs') < 200);
    assert.equal(mean('c3_fixed4', (r) => r.failures), 0);
  });
  test('the HPA scales, but late: between one and four Pods from the start', () => {
    for (const r of runs('c3_hpa')) {
      const first = r.events.find((e) => e.type === 'hpa_scaled');
      assert.ok(first.t > 200000 && first.t < 270000 && first.to === 2 && first.utilizationPct > 66);
      assert.ok(during(r, ...C3_WINDOWS[2], 'podsReady') < 4);
    }
    for (const step of [1, 2]) {
      assert.ok(at('c3_hpa', step, 'rps') > 1.3 * at('c3_fixed1', step, 'rps'));
      assert.ok(at('c3_hpa', step, 'rps') < 0.9 * at('c3_fixed4', step, 'rps'));
      assert.ok(at('c3_hpa', step, 'p95WindowMs') > 5 * at('c3_fixed4', step, 'p95WindowMs'));
    }
  });
  test('the new Pod gets no traffic until new connections arrive', () => {
    const [r] = runs('c3_hpa');
    const ready = r.events.find((e) => e.type === 'pod_ready' && e.t > 0);
    const cpu = (from, to) => average(r.buckets.filter((b) => b.t > from && b.t <= to).map((b) => b.processes.find((p) => p.id.startsWith(ready.pod))?.cpuPct ?? 0));
    assert.ok(ready.t / 1000 < 265);
    assert.ok(cpu(ready.t / 1000 + 1, 269) < 5);
    assert.ok(cpu(290, 360) > 20);
  });
  test('pool 5: the pool is the wall, CPU stays low, the HPA never moves', () => {
    for (const r of runs('c3_hpa_pool5')) {
      assert.equal(count(r, 'hpa_scaled'), 0);
      assert.ok(Math.max(...r.buckets.map((b) => b.hpaCpuPct)) < 40);
      assert.ok(during(r, 225, 270, 'p95WindowMs') > 10000);
      assert.ok(during(r, 225, 450, 'podsReady') < 0.5);
    }
  });
});

test('every K8S_MEASURED number appears in its source file', () => {
  const root = new URL('../../../../', import.meta.url);
  const forms = (n) => {
    const list = [String(n), n.toFixed(1), n.toFixed(2), n.toLocaleString('en-US')];
    if (n >= 1000) list.push(`${n / 1000} s`, `${n / 1000} 秒`);
    return list;
  };
  for (const [id, run] of Object.entries(K8S_MEASURED)) {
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

test('Kubernetes model gaps refer to runs that exist', () => {
  for (const gap of K8S_MODEL_GAPS) for (const id of gap.runs) assert.ok(K8S_SCENARIOS[id], `${gap.id}: ${id}`);
});
