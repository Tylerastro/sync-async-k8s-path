import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ComposeTopology, compileProgram, createSim, normalizeConfig, runScenario, SCENARIOS, stepCurve, usersAt } from '../index.js';

const NO_WAIT = { waitMin: 0, waitMax: 0 };
const NO_PROBE = { enabled: false };
const busy = (extra = {}) => ({
  load: { users: 100, spawnRate: 100, ...NO_WAIT },
  endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 50 }] },
  ...extra,
});

describe('determinism', () => {
  test('same config and seed give the same buckets, another seed does not', () => {
    const run = (seed) => JSON.stringify(runScenario(SCENARIOS.a1_users100.config, 20, { seed }).buckets);
    assert.equal(run(7), run(7));
    assert.notEqual(run(7), run(8));
  });

  test('the size of step() and time slicing do not change the result', () => {
    const whole = createSim(busy(), { seed: 3 });
    whole.step(5000);
    const frames = createSim(busy(), { seed: 3 });
    for (let i = 0; i < 625; i++) frames.step(8);
    const sliced = createSim(busy(), { seed: 3 });
    let owed = 5000;
    let slices = 0;
    while (owed > 0) {
      owed = sliced.step(owed, { maxEvents: 500 });
      slices++;
    }
    assert.ok(slices > 10);
    assert.equal(sliced.now, 5000);
    assert.deepEqual(frames.metrics(), whole.metrics());
    assert.deepEqual(sliced.metrics(), whole.metrics());
  });
});

describe('live knobs', () => {
  test('raising the threadpool lifts sync RPS and marks the bucket', () => {
    const sim = createSim({
      load: { users: 200, spawnRate: 200, ...NO_WAIT },
      endpoint: { kind: 'sync', program: [{ type: 'db', holdMs: 100 }] },
      pool: { size: 100 },
    });
    sim.step(10000);
    assert.deepEqual(sim.apply({ server: { threadpool: 160 } }), ['server.threadpool']);
    sim.step(10000);
    const rps = (from, to) => sim.metrics().filter((b) => b.t > from && b.t <= to).reduce((s, b) => s + b.rps, 0) / (to - from);
    assert.ok(rps(14, 20) > 1.3 * rps(4, 10));
    assert.deepEqual(sim.metrics()[10].events, [{ t: 10000, type: 'knob', keys: ['server.threadpool'] }]);
    assert.deepEqual(sim.apply({ server: { threadpool: 160 } }), [], 'no change, no mark');
  });

  test('invalid patches are rejected as a whole', () => {
    const sim = createSim();
    assert.throws(() => sim.apply({ pool: { size: 50 }, server: { threadpool: 0 } }), (e) => e instanceof RangeError && e.errors[0].key === 'server.threadpool');
    assert.equal(sim.config.pool.size, 20);
    assert.throws(() => sim.apply({ pool: { sizes: 50 } }), /沒有這個旋鈕/);
    assert.throws(() => sim.apply({ load: { waitMin: 5 } }), /最短不能大於最長/);
  });

  test('every other section can change mid-run and the system drains to idle afterwards', () => {
    const sim = createSim(busy(), { seed: 5 });
    const patches = [
      { endpoint: { kind: 'sync' } },
      { pool: { size: 60, maxOverflow: 5 } },
      { pool: { size: 5, maxOverflow: 0 } },
      { endpoint: { program: [{ type: 'cpu', ms: 5 }, { type: 'awaitIO', ms: 20 }, { type: 'blockingIO', ms: 5 }] } },
      { load: { client: 'http', processes: 3, timeoutMs: 1000 } },
      { server: { cpuLimit: 0.5, layer: 'raw', threadpool: 4 } },
      { server: { workers: 3 } },
      { pool: { timeoutMs: 2000 }, probe: { enabled: false } },
      { load: { mode: 'curve', curve: [{ t: 0, users: 300 }, { t: 30, users: 300 }] }, endpoint: { kind: 'async' } },
    ];
    for (const patch of patches) {
      sim.apply(patch);
      sim.step(2000);
    }
    sim.apply({ load: { mode: 'fixed', users: 0, spawnRate: 1000 } });
    sim.step(60000);
    const { gauges, topology } = sim.snapshot();
    for (const key of ['users', 'waitingUsers', 'inflight', 'connections', 'poolInUse', 'poolWaiting', 'threadsInUse', 'threadsQueued', 'dbActive', 'loopQueued']) {
      assert.equal(gauges[key], 0, key);
    }
    assert.equal(topology.database.connections, 3 * 2 * 5);
  });
});

describe('users going down while their requests are still on the server', () => {
  test('nobody is counted twice, and the requests left behind have a number of their own', () => {
    const curve = [{ t: 0, users: 200 }, { t: 10, users: 3000 }, { t: 15, users: 500 }, { t: 30, users: 500 }];
    const sim = createSim({ load: { mode: 'curve', curve } }); // 100 ms query, pool of 100: far more waiting than served
    sim.trigger({ type: 'inject', block: { type: 'awaitIO', ms: 10000 }, count: 3 }); // injected requests belong to no user
    let left = 0;
    for (let i = 0; i < 300; i++) {
      sim.step(100);
      const { gauges, topology: { attacker } } = sim.snapshot();
      const { users, waiting, thinking, abandoned } = attacker;
      for (const [key, value] of Object.entries({ users, waiting, thinking, abandoned })) assert.ok(value >= 0, `${key} ${value} at ${sim.now} ms`);
      assert.equal(waiting + thinking, users);
      assert.deepEqual([gauges.users, gauges.waitingUsers, gauges.abandoned], [users, waiting, abandoned]);
      left = Math.max(left, abandoned);
    }
    assert.ok(left > 1000, `only ${left} requests were left behind: the test does not reach the case it is about`);
    sim.step(60000);
    assert.equal(sim.snapshot().topology.attacker.abandoned, 0);
  });
});

describe('max_connections lowered while running', () => {
  const start = (restart) => {
    const sim = createSim({ load: { users: 50 }, pool: { size: 20 }, memory: { restart } });
    sim.step(5000);
    assert.equal(sim.snapshot().topology.database.connections, 40);
    return sim;
  };
  const open = (sim) => sim.snapshot().topology.database.connections;
  test('below the open connections: PostgreSQL restarts and never holds more than it allows', () => {
    const sim = start('always');
    sim.apply({ db: { maxConnections: 30 } });
    for (let i = 0; i < 20; i++) {
      sim.step(500);
      assert.ok(open(sim) <= 30, `${open(sim)} connections, max 30`);
    }
    sim.apply({ db: { maxConnections: 100 } });
    sim.step(10000);
    assert.equal(open(sim), 40);
    assert.equal(sim.snapshot().topology.containers[0].state, 'running');
  });
  test('above the open connections: nothing restarts', () => {
    const sim = start('never');
    sim.apply({ db: { maxConnections: 50 } });
    sim.step(3000);
    assert.equal(open(sim), 40);
    assert.equal(sim.summary().failures, 0);
  });
});

describe('mechanisms', () => {
  test('one injected blocking call stalls /healthz; the same call in a def endpoint does not', () => {
    const lag = (kind) => {
      const sim = createSim({ load: { users: 0 } });
      sim.step(3000);
      const [id] = sim.trigger({ type: 'inject', kind, block: { type: 'blockingIO', ms: 2000 } });
      sim.step(1000);
      const request = sim.snapshot().requests.find((r) => r.id === id);
      assert.equal(request.stage, 'blocking');
      assert.ok(request.injected && request.progress > 0.4 && request.progress < 0.6);
      assert.equal(sim.snapshot().topology.containers[0].processes[0].loop.blocked, kind === 'async');
      sim.step(3000);
      assert.equal(sim.events().at(-1).type, 'injected_done');
      return Math.max(...sim.metrics().map((b) => b.probe.maxMs ?? 0));
    };
    assert.ok(lag('async') > 1000);
    assert.ok(lag('sync') < 50);
  });

  test('CPU work in threads still slows the event loop down (GIL)', () => {
    const r = runScenario({
      load: { users: 20, spawnRate: 20, ...NO_WAIT },
      endpoint: { kind: 'sync', program: [{ type: 'cpu', ms: 85 }] },
    }, 20);
    assert.ok(r.rps < 12.5, 'threads do not add CPU');
    assert.ok(r.probe.p50Ms > 20);
  });

  test('a CPU limit below one core throttles; above one core it buys nothing', () => {
    const at = (cpuLimit) => runScenario({ ...busy(), load: { users: 200, spawnRate: 200, ...NO_WAIT }, pool: { size: 50 }, server: { cpuLimit } }, 15);
    const [half, one, two] = [0.5, 1, 2].map(at);
    assert.ok(half.cpuPct <= 50.5 && half.rps < 0.75 * one.rps);
    assert.ok(half.sim.snapshot().topology.containers[0].throttledPeriods > 100);
    assert.ok(Math.abs(two.rps / one.rps - 1) < 0.1);
  });

  test('two workers share the load and double the connections', () => {
    const config = { ...busy(), load: { users: 200, spawnRate: 200, ...NO_WAIT }, pool: { size: 50 } };
    const one = runScenario(config, 10);
    const two = runScenario({ ...config, server: { workers: 2 } }, 10);
    assert.ok(two.rps > 1.6 * one.rps);
    assert.equal(one.sim.snapshot().topology.database.connections, 100);
    assert.equal(two.sim.snapshot().topology.database.connections, 200);
    assert.equal(two.buckets.at(-1).processes.length, 2);
  });

  test('waiting longer than pool_timeout gives HTTP 500', () => {
    const r = runScenario({ ...busy(), endpoint: { program: [{ type: 'db', holdMs: 1000 }] }, pool: { size: 5, timeoutMs: 2000 } }, 20);
    assert.ok(r.failuresByType.http_500_pool_timeout > 50);
  });

  test('the client gives up after its own timeout while the server keeps working', () => {
    const r = runScenario({
      load: { users: 5, spawnRate: 5, ...NO_WAIT, timeoutMs: 1000 },
      endpoint: { program: [{ type: 'awaitIO', ms: 3000 }] },
      probe: NO_PROBE,
    }, 10);
    assert.deepEqual(r.failuresByType, { timeout: r.requests });
    assert.ok(r.sim.snapshot().gauges.inflight > 5);
  });

  test('a prewarmed pool that does not fit max_connections fails at startup', () => {
    const sim = createSim({ ...busy(), pool: { size: 120 } });
    sim.step(2000);
    const [container] = sim.snapshot().topology.containers;
    assert.equal(container.state, 'exited');
    assert.equal(container.exitReason, 'startup_failed');
    assert.equal(sim.snapshot().topology.database.connections, 0);
  });

  test('without prewarming the same budget fails later, as HTTP 500', () => {
    const r = runScenario({ ...busy(), pool: { size: 80, prewarm: false }, db: { maxConnections: 30 } }, 5);
    assert.ok(r.failuresByType.http_500_db_refused > 0);
    assert.ok(r.rps > 0);
  });

  test('max_overflow connections close again when they are not needed', () => {
    const sim = createSim({ ...busy(), pool: { size: 5, maxOverflow: 10, prewarm: false } });
    sim.step(3000);
    assert.equal(sim.snapshot().topology.containers[0].processes[0].pools[0].open, 15);
    sim.apply({ load: { users: 0 } });
    sim.step(5000);
    assert.equal(sim.snapshot().topology.containers[0].processes[0].pools[0].open, 5);
  });

  test('kill: gone for good without a restart policy, back after restartMs with one', () => {
    const run = (restart) => {
      const sim = createSim({ ...busy(), memory: { restart, restartMs: 2000 } });
      sim.step(5000);
      sim.trigger({ type: 'kill' });
      sim.step(10000);
      return sim;
    };
    const never = run('never');
    assert.equal(never.metrics().at(-1).rps, 0);
    assert.ok(never.summary().failuresByType.connection_reset > 0 && never.summary().failuresByType.dns_error > 0);
    const always = run('always');
    assert.ok(always.metrics().at(-1).rps > 100);
    assert.equal(always.snapshot().topology.containers[0].restarts, 1);
    assert.ok(always.summary().failuresByType.connection_refused > 0);
    assert.throws(() => always.trigger({ type: 'nope' }), RangeError);
  });
});

test('a topology can probe one process directly and extend knobs and actions', () => {
  const statuses = [];
  class Probing extends ComposeTopology {
    trigger(action) {
      if (action.type !== 'readyz') return super.trigger(action);
      const ops = compileProgram({ kind: 'async', program: [{ type: 'db', holdMs: 0, rows: 0 }] }, 'orm');
      this.container.processes[0].receive({ id: 'readyz', kind: 'async', ops, onDone: (status) => statuses.push(status) });
      return true;
    }
    gauges() {
      return { replicas: this.config.k8s.replicas };
    }
  }
  const knob = { key: 'k8s.replicas', label: 'replicas', type: 'number', min: 1, max: 4, step: 1, integer: true, default: 2, group: 'k8s', chapter: 3 };
  const sim = createSim({ k8s: { replicas: 3 } }, { topology: { knobs: [knob], create: (world) => new Probing(world) } });
  sim.step(1000);
  sim.trigger({ type: 'readyz' });
  sim.step(1000);
  assert.deepEqual(statuses, ['ok']);
  assert.equal(sim.metrics().at(-1).replicas, 3);
  sim.trigger({ type: 'readyz' });
  sim.trigger({ type: 'kill' });
  sim.step(1000);
  assert.equal(statuses.length, 1);
});

describe('snapshot and curve', () => {
  test('snapshot bounds the request sample and keeps ids stable', () => {
    const sim = createSim({ load: { users: 3000, spawnRate: 1000, ...NO_WAIT }, memory: { limitMiB: 2048 } });
    sim.step(6000);
    const a = sim.snapshot({ maxRequests: 150 });
    assert.ok(a.requests.length > 50 && a.requests.length <= 160);
    assert.ok(a.sampleRate >= 16);
    sim.step(16);
    const later = new Set(sim.snapshot({ maxRequests: 150 }).requests.map((r) => r.id));
    assert.ok(a.requests.filter((r) => later.has(r.id)).length > 0.8 * a.requests.length);
    for (const r of a.requests) assert.ok(r.stage && (r.progress === null || (r.progress >= 0 && r.progress <= 1)));
    assert.doesNotThrow(() => structuredClone(a), 'can cross a Worker boundary');
  });

  test('failures say where a sampled request ended, and reading them changes nothing', () => {
    const run = (look) => {
      const sim = createSim(busy({ pool: { size: 1, timeoutMs: 1000 }, load: { users: 60, spawnRate: 60, ...NO_WAIT } }));
      const seen = new Map();
      for (let i = 0; i < 200; i++) {
        sim.step(20);
        if (look) for (const f of sim.snapshot({ maxRequests: 200 }).failures) seen.set(f.id, f);
      }
      return { sim, seen };
    };
    const { sim, seen } = run(true);
    const failed = Object.values(sim.metrics().reduce((sum, b) => ({ ...sum, [b.t]: b.failRps }), {})).reduce((a, b) => a + b, 0);
    assert.ok(failed > 20 && seen.size >= failed);
    const { requests, failures } = sim.snapshot();
    assert.ok(failures.length <= 64);
    for (const f of failures) {
      assert.equal(f.status, 'http_500_pool_timeout');
      assert.equal(f.processId, 'app/w0');
      assert.ok(!requests.some((r) => r.id === f.id), 'a failure is over');
    }
    assert.deepEqual(sim.metrics(), run(false).sim.metrics());

    const since = sim.now - 500;
    const recent = sim.snapshot({ maxRequests: 200, maxFailures: 1000, failuresSince: since });
    assert.ok(recent.failures.every((f) => f.t >= since) && !recent.failuresCut);
    assert.deepEqual(recent.failures.map((f) => f.id), [...seen.values()].filter((f) => f.t >= since).map((f) => f.id), 'all of them, and no others');
    assert.ok(sim.snapshot({ maxFailures: 1 }).failuresCut);

    const crowd = createSim({ load: { users: 2000, spawnRate: 1000, ...NO_WAIT }, probe: NO_PROBE, memory: { limitMiB: 2048 } });
    crowd.step(4000);
    crowd.trigger({ type: 'kill' });
    crowd.step(200);
    const after = crowd.snapshot({ maxRequests: 150 });
    assert.ok(after.failures.length > 0 && after.failures.every((f) => f.id % after.sampleRate === 0));
  });

  test('metrics({ since }) returns only newer buckets', () => {
    const sim = createSim();
    sim.step(5000);
    assert.deepEqual(sim.metrics().map((b) => b.t), [1, 2, 3, 4, 5]);
    assert.deepEqual(sim.metrics({ since: 3 }).map((b) => b.t), [4, 5]);
  });

  test('user curves interpolate and hold their ends', () => {
    const curve = stepCurve([[10, 10], [100, 50]], 60);
    assert.equal(usersAt(curve, 30000), 10);
    assert.equal(Math.round(usersAt(curve, 60900)), 55);
    assert.equal(usersAt(curve, 500000), 100);
  });

  test('every scenario is a valid config and partial configs are filled in', () => {
    for (const { config } of Object.values(SCENARIOS)) assert.equal(normalizeConfig(config).db.maxConnections, 200);
  });
});

test('A8 (5,000 users, 240 simulated seconds) runs headless in a few seconds', () => {
  const started = performance.now();
  const r = runScenario(SCENARIOS.a8_async.config, 240);
  const ms = performance.now() - started;
  console.log(`A8 async: ${ms.toFixed(0)} ms, ${r.sim.sched.processed} events`);
  assert.ok(ms < 5000, `${ms} ms`);
});
