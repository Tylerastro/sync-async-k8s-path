/** The lab runs of phase A as simulator configs. Keys match MEASURED in calibration.js. */
import { MEASURED } from './calibration.js';

const CONSTANT_0 = { waitMin: 0, waitMax: 0 };
const BETWEEN_1_3 = { waitMin: 1, waitMax: 3 };
const NO_PROBE = { enabled: false };
const posts = (holdMs) => [{ type: 'db', holdMs }];

/** StepLoadShape of labs/a8_step_load: 10 -> 100 -> 1,000 -> 5,000, spawn rate 10 / 50 / 100 / 200. */
export function stepCurve(steps, stepSeconds) {
  const curve = [{ t: 0, users: 0 }];
  let users = 0;
  steps.forEach(([target, spawnRate], i) => {
    const start = i * stepSeconds;
    if (i > 0) curve.push({ t: start, users });
    curve.push({ t: start + (target - users) / spawnRate, users: target });
    users = target;
  });
  curve.push({ t: steps.length * stepSeconds, users });
  return curve;
}

export const A8_CURVE = stepCurve([[10, 10], [100, 50], [1000, 100], [5000, 200]], 60);

/** @type {Record<string, {seconds: number, config: object, measured: object}>} */
export const SCENARIOS = {};

function add(id, seconds, config) {
  SCENARIOS[id] = { seconds, config, measured: MEASURED[id] };
}

for (const users of [10, 50, 100]) {
  add(`a1_users${users}`, 40, {
    load: { users, spawnRate: 50, ...BETWEEN_1_3, profile: 'browse', client: 'http' },
    endpoint: { kind: 'async', program: posts(100) },
    pool: { size: 20 },
    probe: NO_PROBE,
  });
}

for (const [id, client, processes] of [['a2_http', 'http', 1], ['a2_fast', 'fast', 1], ['a2_fast_p4', 'fast', 4]]) {
  add(id, 30, {
    load: { users: 300, spawnRate: 100, ...CONSTANT_0, profile: 'healthz', client, processes },
    probe: NO_PROBE,
  });
}

for (const [id, block] of [
  ['a3_async_sleep', { type: 'awaitIO', ms: 1000 }],
  ['a3_sync_sleep', { type: 'blockingIO', ms: 1000 }],
  // fib(30) holds the event loop about 85 ms (labs/a3_event_loop/README.md: 1 / 11.83)
  ['a3_cpu', { type: 'cpu', ms: 84 }],
]) {
  add(id, 30, {
    load: { users: 20, spawnRate: 21, ...CONSTANT_0, client: 'http' },
    endpoint: { kind: 'async', program: [block] },
    probe: { enabled: true, intervalMs: 500, timeoutMs: 5000 },
  });
}

for (const kind of ['async', 'sync']) {
  for (const users of [50, 100, 200, 400]) {
    add(`a4_${kind}_u${users}`, 30, {
      load: { users, spawnRate: users / 2, ...CONSTANT_0 },
      endpoint: { kind, program: posts(100) },
      pool: { size: 100 },
      probe: NO_PROBE,
    });
  }
  for (const size of [10, 20, 50, 100]) {
    add(`a5_${kind}_pool${size}`, 30, {
      load: { users: 200, spawnRate: 100, ...CONSTANT_0 },
      endpoint: { kind, program: posts(50) },
      pool: { size },
      probe: NO_PROBE,
    });
  }
  for (const threadpool of [20, 40, 80, 160]) {
    add(`a6_${kind}_tp${threadpool}`, 30, {
      load: { users: 200, spawnRate: 100, ...CONSTANT_0 },
      endpoint: { kind, program: posts(100) },
      server: { threadpool },
      pool: { size: 100 },
      probe: NO_PROBE,
    });
  }
  for (const layer of ['raw', 'core', 'orm']) {
    add(`a7_${kind}_${layer}`, 45, {
      load: { users: 100, spawnRate: 50, ...CONSTANT_0 },
      endpoint: { kind, program: posts(100) },
      server: { layer },
      pool: { size: 100 },
      probe: NO_PROBE,
    });
  }
  add(`a8_${kind}`, 240, {
    load: { mode: 'curve', curve: A8_CURVE, ...BETWEEN_1_3, profile: 'social' },
    endpoint: { kind, program: posts(100) },
    pool: { size: 100 },
    probe: NO_PROBE,
  });
}
