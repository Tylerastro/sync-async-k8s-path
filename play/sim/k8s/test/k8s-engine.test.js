import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { getPath, KNOBS, normalizeConfig } from '../../index.js';
import { connectionBudget, createK8sSim, K8S_BASE, K8S_KNOBS, K8S_SCENARIOS, k8sTopology, mergePartials, runK8sScenario } from '../index.js';

const KNOB_LIST = [...KNOBS, ...K8S_KNOBS];
const full = (config = {}) => normalizeConfig(mergePartials(K8S_BASE, config), KNOB_LIST);
const steady = (extra = {}) =>
  mergePartials({ load: { users: 100, spawnRate: 100, waitMin: 0.1, waitMax: 0.1 }, endpoint: { program: [{ type: 'db', holdMs: 20 }] }, k8s: { replicas: 2 } }, extra);
const k8s = (sim) => sim.snapshot().topology;
const types = (sim) => sim.events().map((e) => e.type);

describe('Kubernetes: knobs and determinism', () => {
  test('knob keys are unique, defaults valid, every scenario valid', () => {
    assert.equal(new Set(KNOB_LIST.map((k) => k.key)).size, KNOB_LIST.length);
    for (const knob of K8S_KNOBS) assert.deepEqual(getPath(full(), knob.key), knob.default, knob.key);
    for (const { config } of Object.values(K8S_SCENARIOS)) full(config);
  });
  test('same seed, same result, whatever the step size', () => {
    const timeline = [{ t: 5, action: { type: 'rollout' } }, { t: 12, action: { type: 'kill' } }];
    const run = (seed) => JSON.stringify(runK8sScenario(steady(), 25, { seed, timeline }).buckets);
    assert.equal(run(4), run(4));
    assert.notEqual(run(4), run(5));
    const whole = createK8sSim(steady());
    whole.step(8000);
    const sliced = createK8sSim(steady());
    for (let owed = 8000; owed > 0; ) owed = sliced.step(owed, { maxEvents: 700 });
    assert.deepEqual(sliced.metrics(), whole.metrics());
  });
  test('the snapshot can cross a Worker boundary', () => {
    const sim = createK8sSim(steady({ hpa: { enabled: true }, pgbouncer: { enabled: true } }));
    sim.step(3000);
    const snapshot = sim.snapshot();
    assert.deepEqual(structuredClone(snapshot), snapshot);
    const ids = new Set(snapshot.topology.pods.map((p) => p.name));
    for (const c of snapshot.topology.containers) assert.ok(ids.has(c.id));
  });
});

describe('Service', () => {
  test('connections stay on their Pod: a Pod added later gets nothing, new users do reach it', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 1 } }));
    sim.step(5000);
    sim.apply({ k8s: { replicas: 2 } });
    sim.step(15000);
    const [old, fresh] = k8s(sim).pods;
    assert.ok(fresh.ready);
    assert.deepEqual([old.connections, fresh.connections], [100, 0]);
    sim.apply({ load: { users: 200 } });
    sim.step(5000);
    assert.ok(k8s(sim).pods[1].connections > 25 && k8s(sim).pods[0].connections >= 100);
  });
  test('without endpoints clients are refused or left hanging, and come back when a Pod is Ready', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 0 } }));
    sim.step(5000);
    const { failuresByType, okRps } = sim.summary();
    assert.equal(okRps, 0);
    assert.ok(failuresByType.connection_refused >= 6 && failuresByType.connection_refused <= 12);
    sim.apply({ k8s: { replicas: 1 } });
    sim.step(30000);
    assert.ok(sim.metrics().at(-1).rps > 400);
  });
});

describe('Pods', () => {
  test('a new Pod goes Pending -> ContainerCreating -> Running -> Ready in 2 to 7 s', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 1 } }));
    sim.step(1000);
    sim.apply({ k8s: { replicas: 2 } });
    const seen = [];
    for (let i = 0; i < 100; i++) {
      sim.step(100);
      const pod = k8s(sim).pods[1];
      const state = pod.ready ? 'Ready' : pod.status;
      if (seen.at(-1) !== state) seen.push(state);
      if (pod.ready) assert.ok(pod.readyAt - 1000 >= 2000 && pod.readyAt - 1000 <= 7000);
    }
    assert.deepEqual(seen, ['ContainerCreating', 'Running', 'Ready']);
  });
  test('Pods that do not fit on the node stay Pending until there is room', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 1, nodeCores: 2, cpuRequest: 1 } }));
    sim.apply({ k8s: { replicas: 3 } });
    sim.step(10000);
    assert.deepEqual(k8s(sim).pods.map((p) => p.status), ['Running', 'Running', 'Pending']);
    sim.apply({ k8s: { nodeCores: 4 } });
    sim.step(10000);
    assert.equal(k8s(sim).deployment.ready, 3);
  });
  test('kill: connections drop, the Deployment replaces the Pod', () => {
    const sim = createK8sSim(steady());
    sim.step(5000);
    const victim = k8s(sim).pods[1].name;
    assert.equal(sim.trigger({ type: 'kill', podId: victim }), true);
    sim.step(10000);
    assert.ok(sim.summary().failuresByType.connection_reset > 5);
    const { pods, deployment } = k8s(sim);
    assert.ok(!pods.some((p) => p.name === victim));
    assert.equal(deployment.ready, 2);
    assert.throws(() => sim.trigger({ type: 'kill', podId: 'nope' }), /沒有這個 Pod/);
  });
  test('deletePod together with one replica less removes exactly that Pod', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 3 } }));
    sim.step(3000);
    sim.trigger({ type: 'deletePod', podId: k8s(sim).pods[0].name });
    sim.apply({ k8s: { replicas: 2 } });
    sim.step(1000);
    assert.deepEqual(k8s(sim).pods.map((p) => p.terminating), [true, false, false]);
    sim.step(9000);
    assert.equal(k8s(sim).pods.length, 2);
    assert.equal(sim.summary().failures, 0);
  });
  test('a crash restarts the container in the same Pod', () => {
    const sim = createK8sSim(steady());
    sim.step(3000);
    sim.trigger({ type: 'crash' });
    sim.step(10000);
    const [pod] = k8s(sim).pods;
    assert.deepEqual([pod.restarts, pod.lastReason, pod.ready], [1, 'crashed', true]);
  });
  test('over the memory limit the container is OOM-killed and ends up in CrashLoopBackOff', () => {
    const sim = createK8sSim(steady({ load: { users: 3000, spawnRate: 1000 }, memory: { limitMiB: 96 }, k8s: { replicas: 1 } }));
    sim.step(30000);
    assert.ok(types(sim).filter((t) => t === 'oom').length >= 2);
    assert.ok(sim.metrics().some((b) => b.podsCrashLooping > 0));
  });
  test('a request longer than the grace period is cut off', () => {
    const slow = steady({ load: { users: 5 }, endpoint: { program: [{ type: 'awaitIO', ms: 9000 }] }, k8s: { replicas: 1, graceSec: 3, preStopSec: 0 } });
    const cut = createK8sSim(slow);
    cut.step(2000);
    cut.trigger({ type: 'deletePod' });
    cut.step(4000);
    assert.ok(types(cut).includes('grace_period_exceeded'));
    assert.equal(cut.summary().failuresByType.connection_reset, 5);
  });
});

describe('Deployment', () => {
  test('maxUnavailable 1 / maxSurge 0 never exceeds the replicas and frees connections first', () => {
    // pool 50: the same budget that hangs with maxSurge 1 (B4)
    const sim = createK8sSim(steady({ pool: { size: 50 }, k8s: { maxSurge: 0, maxUnavailable: 1 } }));
    sim.step(3000);
    sim.trigger({ type: 'rollout' });
    sim.step(60000);
    assert.equal(k8s(sim).deployment.rollout.status, 'complete');
    assert.ok(sim.metrics().every((b) => b.podsTotal - b.podsTerminating <= 2));
  });
  test('rollback ends a stuck rollout', () => {
    const sim = createK8sSim(steady({ pool: { size: 50 } }));
    sim.trigger({ type: 'rollout' });
    sim.step(20000);
    assert.equal(k8s(sim).deployment.updatedReady, 0);
    sim.trigger({ type: 'rollback' });
    sim.step(5000);
    const { deployment, pods } = k8s(sim);
    assert.equal(deployment.rollout.status, 'complete');
    assert.equal(pods.length, 2);
    assert.throws(() => createK8sSim().trigger({ type: 'rollback' }), /還沒有換過版/);
  });
  test('applyMode decides whether a template knob is live or needs a rollout', () => {
    const live = createK8sSim(steady());
    live.apply({ pool: { size: 30 } });
    assert.ok(k8s(live).containers.every((c) => c.processes[0].pools[0].size === 30));
    assert.equal(k8s(live).deployment.revision, 1);

    const rolled = createK8sSim(steady({ k8s: { applyMode: 'rollout' } }));
    rolled.apply({ pool: { size: 30 } });
    assert.ok(k8s(rolled).containers.every((c) => c.processes[0].pools[0].size === 20));
    rolled.step(60000);
    assert.equal(k8s(rolled).deployment.rollout.status, 'complete');
    assert.ok(k8s(rolled).containers.every((c) => c.processes[0].pools[0].size === 30));
    assert.equal(rolled.summary().failures, 0);
  });
  test('workers always roll out, without an outage', () => {
    const sim = createK8sSim(steady({ pool: { size: 10 } }));
    sim.step(3000);
    sim.apply({ server: { workers: 2 } });
    sim.step(40000);
    assert.ok(k8s(sim).containers.every((c) => c.processes.length === 2));
    assert.equal(sim.summary().failures, 0);
  });
});

describe('max_connections lowered while running', () => {
  test('below the open connections: only the Pods that fit come back', () => {
    const sim = createK8sSim(steady({ k8s: { replicas: 4 } }));
    sim.step(5000);
    assert.equal(k8s(sim).database.connections, 160);
    sim.apply({ db: { maxConnections: 90 } });
    for (let i = 0; i < 30; i++) {
      sim.step(1000);
      assert.ok(k8s(sim).database.connections <= 90, `${k8s(sim).database.connections} connections, max 90`);
    }
    assert.equal(k8s(sim).deployment.ready, 2);
  });
  test('PgBouncer opens its server connections again within the new limit', () => {
    const sim = createK8sSim(steady({ pgbouncer: { enabled: true, defaultPoolSize: 20 } }));
    sim.step(5000);
    assert.equal(k8s(sim).database.connections, 20);
    sim.apply({ db: { maxConnections: 10 } });
    for (let i = 0; i < 20; i++) {
      sim.step(1000);
      assert.ok(k8s(sim).database.connections <= 10);
    }
    assert.equal(k8s(sim).deployment.ready, 2);
    assert.ok(sim.metrics().at(-1).rps > 0);
  });
});

describe('PgBouncer', () => {
  test('dragged in and out while running: connections follow, nothing fails', () => {
    const sim = createK8sSim(steady());
    sim.step(3000);
    assert.equal(sim.metrics().at(-1).dbConnections, 80);
    sim.apply({ pgbouncer: { enabled: true, defaultPoolSize: 10 } });
    sim.step(40000);
    assert.equal(k8s(sim).pgbouncer.clients, 80);
    assert.ok(sim.metrics().at(-1).dbConnections <= 10);
    sim.apply({ pgbouncer: { enabled: false } });
    sim.step(40000);
    assert.equal(k8s(sim).pgbouncer.servers, 0);
    assert.equal(sim.metrics().at(-1).dbConnections, 80);
    assert.equal(sim.summary().failures, 0);
  });
  test('a Pod keeps the way to the database of its revision, and says which one', () => {
    const sim = createK8sSim(steady());
    sim.step(3000);
    assert.ok(k8s(sim).pods.every((pod) => pod.viaPgbouncer === false));
    sim.apply({ pgbouncer: { enabled: true } });
    sim.step(100);
    const { pods, pgbouncer, deployment, database } = k8s(sim);
    assert.ok(pgbouncer.enabled && pgbouncer.servers === 0 && database.connections >= 80, 'the old Pods are still connected directly');
    for (const pod of pods) assert.equal(pod.viaPgbouncer, pod.revision === deployment.revision);
    sim.step(40000);
    assert.ok(k8s(sim).pods.every((pod) => pod.viaPgbouncer));
  });
  test('MAX_CLIENT_CONN too small: Pods cannot start', () => {
    const sim = createK8sSim(steady({ pgbouncer: { enabled: true, maxClientConn: 60 } }));
    sim.step(5000);
    assert.equal(k8s(sim).deployment.ready, 1);
    assert.ok(k8s(sim).pgbouncer.refused > 0);
  });
});

describe('HPA', () => {
  const load = { load: { users: 400, spawnRate: 400, waitMin: 0, waitMax: 0 }, k8s: { replicas: 1 } };
  test('scales up to max, not beyond, and down only after the stabilization window', () => {
    const sim = createK8sSim(steady({ ...load, hpa: { enabled: true, max: 3, targetCpuPct: 20, scaleDownWindowSec: 60 }, pgbouncer: { enabled: true, defaultPoolSize: 80 } }));
    sim.step(90000); // a Pod needs two metrics-server scrapes before the HPA sees it
    const { deployment, hpa } = k8s(sim);
    assert.ok(hpa.utilizationPct > hpa.scaleUpAbovePct, 'would like even more Pods');
    assert.equal(deployment.replicas, 3);
    const high = 3;
    sim.apply({ load: { users: 0, spawnRate: 1000 } });
    sim.step(30000);
    assert.equal(k8s(sim).deployment.replicas, high);
    sim.step(120000);
    assert.equal(k8s(sim).deployment.replicas, 1);
  });
  test('within the tolerance nothing happens', () => {
    const sim = createK8sSim(steady({ ...load, hpa: { enabled: true, targetCpuPct: 95 } }));
    sim.step(90000);
    const { hpa } = k8s(sim);
    assert.ok(hpa.utilizationPct > 80 && hpa.utilizationPct <= hpa.scaleUpAbovePct);
    assert.equal(hpa.reason, 'within_tolerance');
    assert.equal(hpa.desired, 1);
  });
  test('switching it on respects min, switching it off returns to replicas', () => {
    const sim = createK8sSim(steady({ load: { users: 0 }, k8s: { replicas: 1 } }));
    sim.apply({ hpa: { enabled: true, min: 3 } });
    sim.step(20000);
    assert.equal(k8s(sim).deployment.ready, 3);
    sim.apply({ hpa: { enabled: false } });
    sim.step(20000);
    assert.equal(k8s(sim).pods.length, 1);
  });
});

describe('connection budget', () => {
  test('the examples of chapters 3 and 4', () => {
    const budget = (config) => connectionBudget(full(config));
    const b4 = budget({ k8s: { replicas: 2 }, pool: { size: 30 } });
    assert.deepEqual([b4.steady, b4.peak, b4.fits], [120, 180, true]);
    const deadlock = budget({ k8s: { replicas: 2 }, pool: { size: 50 } });
    assert.deepEqual([deadlock.steady, deadlock.steadyFits, deadlock.peak, deadlock.fits], [200, true, 300, false]);
    assert.equal(budget({ k8s: { replicas: 4 } }).peak, 200);
    assert.equal(budget({ k8s: { replicas: 1 }, server: { workers: 4 } }).peak, 320);
    assert.equal(budget({ k8s: { replicas: 4 } }).maxReplicas, 4);
    const c3 = budget({ hpa: { enabled: true }, pool: { size: 50 }, pgbouncer: { enabled: true, defaultPoolSize: 150 }, db: { reserved: 50 } });
    assert.deepEqual([c3.peak, c3.limit, c3.servers.max, c3.servers.limit, c3.fits], [500, 1000, 150, 150, true]);
    assert.equal(budget({ k8s: { replicas: 2, strategy: 'Recreate' }, pool: { size: 50 } }).fits, true);
  });
});

test('every knob can change mid-run and the cluster settles', () => {
  const sim = createK8sSim(steady({ hpa: { enabled: true } }), { seed: 9 });
  const patches = [
    { k8s: { strategy: 'Recreate' }, server: { workers: 2 } },
    { pgbouncer: { enabled: true, defaultPoolSize: 5 } },
    { readiness: { enabled: false }, liveness: { periodSec: 2 } },
    { k8s: { applyMode: 'rollout', strategy: 'RollingUpdate', maxUnavailable: 2 }, pool: { size: 5, maxOverflow: 5 } },
    { server: { cpuLimit: 0.3 }, memory: { limitMiB: 512 } },
    { hpa: { enabled: false }, k8s: { replicas: 0 } },
    { k8s: { replicas: 5, applyMode: 'inPlace' }, readiness: { enabled: true } },
    { pgbouncer: { enabled: false }, endpoint: { kind: 'sync' } },
    { server: { workers: 1, cpuLimit: 1 }, k8s: { replicas: 3 } },
  ];
  for (const patch of patches) {
    sim.apply(patch);
    sim.step(4000);
    sim.trigger({ type: 'kill' === types(sim).at(-1) ? 'crash' : 'rollout' });
    sim.step(4000);
    sim.snapshot();
  }
  sim.step(90000);
  assert.equal(k8s(sim).deployment.ready, 3);
  assert.equal(k8s(sim).deployment.rollout.status, 'complete');
  sim.apply({ load: { users: 0, spawnRate: 1000 } });
  sim.step(90000);
  const { gauges, topology } = sim.snapshot();
  assert.equal(gauges.inflight, 0);
  assert.equal(topology.database.active, 0);
  assert.equal(topology.database.connections, 3 * 2 * 5);
  assert.equal(topology.pgbouncer.clients, 0);
});

test('4 Pods and 3,000 users run far faster than real time', () => {
  const { config } = K8S_SCENARIOS.c3_fixed4;
  const sim = createK8sSim(mergePartials(config, { load: { mode: 'fixed', users: 3000, spawnRate: 1000 } }));
  sim.step(5000);
  const started = performance.now();
  sim.step(20000);
  assert.ok(performance.now() - started < 2000, 'below 100 ms of CPU per simulated second');
  assert.ok(k8sTopology.knobs === K8S_KNOBS);
});
