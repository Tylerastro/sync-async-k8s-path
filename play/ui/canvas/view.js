/**
 * What a node kind gets to see: the state, the latest snapshot and bucket, and a few lookups. One object for the life of
 * the canvas, refreshed before every use. DOM-free.
 *
 *   state, config, topology (id), snapshot, topo (snapshot.topology), bucket (last closed second, or null before the first),
 *   before (the second before that one, or null)
 *   looked                  id of the node the learner has selected or points at, or null
 *   time (ms), dt (s), still (reduced motion or flat resting), moving (the simulation runs)
 *   usesDatabase            false in a mission that never touches PostgreSQL
 *   requestsOf(processId)   sampled requests in a process          requestsAt(stage)  the same by stage
 *   processAlive(id)        cpuOf(processId), lagOf(processId)     last second's CPU % and event loop lag in ms
 *   slots(key).take(ids)    stable seat numbers: Map id -> lowest free index
 *   memo(key, create)       something a kind remembers between frames; forgotten when a new run starts
 *   session                 for drops, actions and removals
 */
export function createView({ session }) {
  const seats = new Map();
  const memos = new Map();
  let byProcess = null;
  let byStage = null;
  let cpu = new Map();
  let lag = new Map();
  let alive = new Set();

  const group = (key) => {
    const map = new Map();
    for (const req of view.snapshot.requests) map.get(req[key])?.push(req) ?? map.set(req[key], [req]);
    return map;
  };

  const view = {
    session,
    state: null,
    config: null,
    snapshot: null,
    topo: null,
    bucket: null,
    before: null,
    looked: null,
    time: 0,
    dt: 0,
    still: false,
    moving: false,
    requestsOf: (id) => (byProcess ??= group('processId')).get(id) ?? [],
    requestsAt: (stage) => (byStage ??= group('stage')).get(stage) ?? [],
    processAlive: (id) => alive.has(id),
    cpuOf: (id) => cpu.get(id) ?? 0,
    lagOf: (id) => lag.get(id) ?? 0,
    slots(key) {
      const map = seats.get(key) ?? seats.set(key, new Map()).get(key);
      return {
        take(ids) {
          const wanted = new Set(ids);
          for (const id of map.keys()) if (!wanted.has(id)) map.delete(id);
          const taken = new Set(map.values());
          let next = 0;
          for (const id of wanted) {
            if (map.has(id)) continue;
            while (taken.has(next)) next++;
            taken.add(next);
            map.set(id, next);
          }
          return map;
        },
      };
    },
    memo: (key, create) => memos.get(key) ?? memos.set(key, create()).get(key),
    /** A new frame from the engine. */
    see(snapshot, bucket, before = null) {
      view.snapshot = snapshot;
      view.topo = snapshot.topology;
      view.bucket = bucket;
      view.before = before;
      byProcess = null;
      byStage = null;
      cpu = new Map((bucket?.processes ?? []).map((p) => [p.id, p.cpuPct]));
      lag = new Map((bucket?.processes ?? []).map((p) => [p.id, p.loopLagMs]));
      alive = new Set(snapshot.topology.containers.filter((c) => c.state === 'running').flatMap((c) => c.processes.filter((p) => p.alive).map((p) => p.id)));
    },
    forget() {
      seats.clear();
      memos.clear();
    },
    set(state) {
      view.state = state;
      view.config = state.config;
      view.topology = state.topology;
    },
    get usesDatabase() {
      return usesDatabase(view);
    },
    /** The frame still belongs to the environment the state names: right after a switch they differ for a moment. */
    get consistent() {
      return (view.topology === 'k8s') === (view.topo?.deployment !== undefined);
    },
  };
  return view;
}

const DEFAULT_PROGRAM = [{ type: 'db' }];

/** Some questions, like A3, are not about the database. Showing one that nobody calls would only distract. */
function usesDatabase({ state, config, snapshot }) {
  if (state.topology !== 'compose' || state.mode === 'sandbox') return true;
  if (config.load.profile === 'healthz') return false;
  if (config.load.profile !== 'single') return true;
  const inMission = state.mission?.runs.some((run) => (run.config.endpoint?.program ?? DEFAULT_PROGRAM).some((b) => b.type === 'db'));
  return inMission || config.endpoint.program.some((b) => b.type === 'db') || (snapshot?.requests.some((req) => req.stage === 'db') ?? false);
}
