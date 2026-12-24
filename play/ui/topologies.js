/**
 * Simulator topologies by name. A name, not an object, travels to the Worker, so both sides look it up here.
 * To add one: import it and add a line. `label` is shown in the sandbox's environment switch; `sandbox` is the config it
 * starts with there.
 */
import { composeTopology, KNOBS } from '../sim/index.js';
import { k8sTopology } from '../sim/k8s/index.js';

export const TOPOLOGIES = {
  compose: {
    label: 'Docker Compose',
    topology: composeTopology,
    sandbox: {
      load: { users: 200, spawnRate: 100, waitMin: 0, waitMax: 0 },
      endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 20 }] },
      pool: { size: 20 }, // room for a few workers: each opens it twice, and PostgreSQL gives 200
    },
  },
  k8s: {
    label: 'Kubernetes',
    topology: k8sTopology,
    // The Pod of k8s/app.yaml: 1 core, 256 MiB without swap, a pool that leaves room for a rollout.
    sandbox: {
      load: { users: 200, spawnRate: 100, waitMin: 0, waitMax: 0 },
      endpoint: { kind: 'async', program: [{ type: 'db', holdMs: 20 }] },
      server: { cpuLimit: 1 },
      pool: { size: 20 },
      memory: { limitMiB: 256, swapMiB: 0, restart: 'always' },
      probe: { enabled: false },
      k8s: { replicas: 2 },
    },
  },
};

export function topologyFor(id) {
  const entry = TOPOLOGIES[id];
  if (!entry) throw new RangeError(`unknown topology: ${id}`);
  return entry.topology;
}

/** Every knob available in a topology. */
export const knobsFor = (id) => [...KNOBS, ...topologyFor(id).knobs];
