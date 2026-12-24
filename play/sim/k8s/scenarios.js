/** The lab runs of phases B and C as simulator configs. Keys match K8S_MEASURED. */
import { runScenario, createSim } from '../sim.js';
import { stepCurve } from '../scenarios.js';
import { K8S_MEASURED } from './calibration.js';
import { k8sTopology } from './topology.js';

/** Values of k8s/app.yaml that differ from the knob defaults: 1 core, no swap, 2 Pods of pool 20. */
export const K8S_BASE = Object.freeze({
  server: { cpuLimit: 1 },
  memory: { swapMiB: 0, restart: 'always' },
  probe: { enabled: false },
});

/** Merge partial configs, later ones win. Arrays are replaced. */
export function mergePartials(...parts) {
  const out = {};
  for (const part of parts) {
    for (const [key, value] of Object.entries(part ?? {})) {
      const nested = value && typeof value === 'object' && !Array.isArray(value);
      out[key] = nested ? mergePartials(out[key], value) : value;
    }
  }
  return out;
}

/** createSim() with the Kubernetes topology and K8S_BASE underneath the given config. */
export function createK8sSim(config = {}, options = {}) {
  return createSim(mergePartials(K8S_BASE, config), { ...options, topology: k8sTopology });
}

/** runScenario() with the Kubernetes topology and K8S_BASE underneath the given config. */
export function runK8sScenario(config, seconds, options = {}) {
  return runScenario(mergePartials(K8S_BASE, config), seconds, { ...options, topology: k8sTopology });
}

const CONSTANT_0 = { waitMin: 0, waitMax: 0 };
const posts = (holdMs) => [{ type: 'db', holdMs }];
const NO_PROBES = { readiness: { enabled: false }, liveness: { enabled: false } };

/** @type {Record<string, {seconds: number, config: object, timeline?: object[], measured: object}>} */
export const K8S_SCENARIOS = {};

function add(id, seconds, config, timeline) {
  K8S_SCENARIOS[id] = { seconds, config: mergePartials(K8S_BASE, config), measured: K8S_MEASURED[id], ...(timeline && { timeline }) };
}

const single = (kind, cpuLimit) => ({
  load: { users: 200, spawnRate: 100, ...CONSTANT_0 },
  endpoint: { kind, program: posts(50) },
  server: { cpuLimit },
  pool: { size: 50 },
  k8s: { cpuRequest: 0.5 },
  ...NO_PROBES, // added in B3
});
for (const kind of ['async', 'sync']) {
  add(`b1_${kind}`, 30, single(kind, 2));
  for (const [suffix, limit] of [['05', 0.5], ['1', 1], ['2', 2]]) add(`b2_${kind}_cpu${suffix}`, 30, single(kind, limit));
}

const stuck = {
  load: { users: 20, spawnRate: 21, ...CONSTANT_0, client: 'http' },
  endpoint: { kind: 'async', program: [{ type: 'blockingIO', ms: 1000 }] },
  probe: { enabled: true, intervalMs: 500, timeoutMs: 5000 },
};
add('b3_liveness', 150, { ...stuck, k8s: { preStopSec: 0 } }); // preStop arrives in B4
add('b3_no_liveness', 150, { ...stuck, k8s: { preStopSec: 0 }, liveness: { enabled: false } });

const rollout = (k8s = {}, size = 30) => ({
  load: { users: 100, spawnRate: 100, waitMin: 0.1, waitMax: 0.1 },
  endpoint: { kind: 'async', program: posts(50) },
  pool: { size },
  k8s: { replicas: 2, cpuRequest: 0.5, ...k8s },
});
const AT_30 = [{ t: 30, action: { type: 'rollout' } }];
add('b4_rolling', 120, rollout(), AT_30);
add('b4_rolling_no_prestop', 120, rollout({ preStopSec: 0 }), AT_30);
add('b4_recreate', 120, rollout({ strategy: 'Recreate' }), AT_30);
add('b4_deadlock', 120, rollout({}, 50), AT_30);

const scale = (pods, workers, size = 20) => ({
  load: { users: 100 * pods * workers, spawnRate: 50 * pods * workers, ...CONSTANT_0 },
  endpoint: { kind: 'async', program: posts(20) },
  server: { workers, cpuLimit: workers },
  memory: { limitMiB: 256 * workers },
  pool: { size },
  k8s: { replicas: pods, cpuRequest: workers },
});
for (const pods of [1, 2, 3, 4]) add(`c1_pods${pods}`, 30, scale(pods, 1));
for (const workers of [2, 4]) add(`c1_workers${workers}`, 30, scale(1, workers));
add('c1_overflow', 60, scale(4, 1, 30));
add('c1_stuck_workers2', 150, { ...stuck, server: { workers: 2, cpuLimit: 2 }, memory: { limitMiB: 512 }, k8s: { cpuRequest: 2 } });
add('c1_stuck_pods2', 150, { ...stuck, k8s: { replicas: 2 } });

const pooled = (holdMs, servers, size) => ({
  load: { users: 400, spawnRate: 200, ...CONSTANT_0 },
  endpoint: { kind: 'async', program: posts(holdMs) },
  pool: { size },
  k8s: { replicas: 4 },
  pgbouncer: servers ? { enabled: true, defaultPoolSize: servers } : {},
});
add('c2_q_direct', 30, pooled(0, 0, 20));
add('c2_q_pgb20', 30, pooled(0, 20, 20));
add('c2_q_pgb20_pool50', 30, pooled(0, 20, 50));
add('c2_s_direct', 30, pooled(100, 0, 20));
add('c2_s_pgb20', 30, pooled(100, 20, 20));
add('c2_s_pgb80', 30, pooled(100, 80, 20));

/** labs/c3_hpa: 10 -> 100 -> 1,000 -> 2,000 -> 3,000 users, 90 s each. */
export const C3_CURVE = stepCurve([[10, 10], [100, 50], [1000, 100], [2000, 100], [3000, 100]], 90);
/** Second half of the 1,000 / 2,000 / 3,000 step, in seconds. */
export const C3_WINDOWS = Object.freeze([[225, 270], [315, 360], [405, 450]]);

const steps = (k8s, hpa, size = 50) => ({
  load: { mode: 'curve', curve: C3_CURVE, waitMin: 1, waitMax: 3, profile: 'social' },
  endpoint: { kind: 'async', program: posts(100) },
  pool: { size },
  db: { reserved: 50 },
  k8s,
  hpa,
  pgbouncer: { enabled: true, defaultPoolSize: 150 },
});
add('c3_fixed1', 450, steps({ replicas: 1 }, {}));
add('c3_hpa', 450, steps({ replicas: 1 }, { enabled: true }));
add('c3_fixed4', 450, steps({ replicas: 4 }, {}));
add('c3_hpa_pool5', 450, steps({ replicas: 1 }, { enabled: true }, 5));
