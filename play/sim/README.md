# play/sim

DOM-free, deterministic discrete-event model of the course's test bench: Locust, one or more uvicorn processes,
connection pools and PostgreSQL. It runs unchanged in node and in the browser (or a module Worker).
It is a model, not a measurement: label its output 模擬 and only `MEASURED` values 實測.

```bash
node --test play/        # all tests, including calibration against labs/a1..a8
```

`play/index.js` exists only for that command: node 22+ no longer walks a directory argument, it runs it.

## API (`import ... from './sim/index.js'`)

| Call | Result |
| --- | --- |
| `createSim(config?, { seed = 1, topology? })` | `Simulation`. `config` is partial; missing knobs get their defaults. |
| `sim.step(dtMs, { maxEvents? })` | Advances simulated time. Returns the ms still owed: 0, unless `maxEvents` stopped it. Call `sim.step(owed, ...)` again to continue. Slicing never changes results. |
| `sim.apply(patch)` | Live knob change, e.g. `{ pool: { size: 50 } }` (`patchFor('pool.size', 50)` builds it). Returns changed keys. Invalid patch: throws `RangeError` with `.errors = [{ key, message }]`, nothing is applied. Arrays (curve, program) are replaced whole. |
| `sim.trigger(action)` | `{ type: 'inject', block, kind = 'async', count = 1 }` (or `program: [...]`) returns request ids. `{ type: 'kill' }`, `{ type: 'restart' }` return true. Unknown: `RangeError`. |
| `sim.snapshot({ maxRequests = 200 })` | Cloneable state for a renderer, see below. |
| `sim.metrics({ since? })` | Closed 1-second buckets (last 900), oldest first; `since` = last `t` already seen. |
| `sim.events()`, `sim.summary()` | Bounded event log; totals since the start. |
| `sim.now`, `sim.config` | Simulated ms; current full config (treat as read-only). |
| `runScenario(config, seconds, { seed, topology, timeline })` | Headless run. `timeline: [{ t: second, patch?, action? }]`. Returns `summary()` plus `cpuPct`, `cpuSteadyPct`, `attackerCpuPct`, `cpuPerRequestMs`, `peakOkRps` (10 s sliding), `peakMemoryMiB`, `buckets`, `sim`. |

**Config** is nested by section: `load`, `endpoint`, `server`, `pool`, `db`, `memory`, `probe`. `KNOBS` in `schema.js`
lists every key with label, unit, range, default, chapter and help. `endpoint.program` is a list of blocks:
`{type:'awaitIO',ms}`, `{type:'blockingIO',ms}`, `{type:'cpu',ms}`, `{type:'db',holdMs,cpuMs?,rows?}`; `BLOCK_TYPES` has
their labels and ranges. `load.mode` `'fixed'` uses `users` and `spawnRate`; `'curve'` uses `curve: [{t: seconds, users}]`.
Users start and stop once per simulated second, as Locust's do. `server.workers`, `pool.engines` and `pool.prewarm`
restart the container when changed live (`restarts: true`). Lowering `db.maxConnections` below
the connections that are open restarts PostgreSQL and with it every app container, which then connects again under the
new limit; any other change of it applies at once. Growing `pool.size` live past `max_connections` keeps the process up with fewer connections open; a process that *starts* that way exits with `startup_failed`.

**Bucket**: `t` (second it closed), `rps` (successful), `failRps`, `failures {type: n}`, `p50Ms`, `p95Ms` (null when
nothing finished), `p50WindowMs`, `p95WindowMs`, `avgWindowMs`, `rpsWindow` (last 10 s, like Locust; `rpsWindow` includes failures), `cpuPct` (sum, 100 = one core),
`processes [{id, cpuPct, loopLagMs, inflight}]`, `loopLagMs` (max), `loopLagAvgMs`, `attackerCpuPct`, `dbCpuPct`,
`probe {ok, failed, maxMs}`, `events` (chart marks), and 100 ms averages of the gauges: `users`, `waitingUsers`, `abandoned`,
`inflight`, `connections`, `loopQueued`, `threadsInUse`, `threadsQueued`, `threadsTotal`, `poolInUse`, `poolWaiting`,
`poolTotal` (the pool the current endpoint kind uses), `dbConnections`, `dbActive`, `memoryMiB`, `memoryDemandMiB`.

**Failure types**: `http_500_pool_timeout`, `http_500_db_refused`, `timeout` (client gave up), `connection_reset`
(process died), `connection_refused` (restarting), `dns_error` (container gone, no restart policy).

**Event types**: `knob {keys}`, `inject`, `injected_done {id, status, ms}`, `action`, `oom`, `startup_failed`, `killed`,
`redeploy`, `restart`. `t` is in ms.

**Snapshot**: `{ t, gauges, topology: { attacker: { client, processes, users, waiting, thinking, abandoned }, containers: [{ id, state, exitReason, restarts, memoryMiB,
memoryDemandMiB, memoryLimitMiB, throttledPeriods, processes: [{ id, alive, accepting, connections, inflight,
loop: { queued, lagMs, busy, blocked, requestId }, threads: { total, inUse, queued }, pools: [...] }] }], database },
sampleRate, requests, failures, failuresCut }`. Each request is `{ id, endpoint, kind, processId, stage, progress, stageAgeMs, ageMs, onThread,
probe, injected, failed }` and stands for `sampleRate` requests (probes and injected ones are always included).
`waiting + thinking` is always `users`. `abandoned` counts requests whose user was stopped (users going down): the server
still works on them, nobody waits for the answer. `failures` holds the latest 64 failed requests of the sample, `{ id, status, stage,
processId, probe, injected, t }`: where each one was when it ended. `snapshot({ maxFailures, failuresSince })` asks for more of them,
or only for those from a moment on, and `failuresCut` tells whether some were left out. A renderer cannot see that otherwise, because a request that ends is no
longer in `requests`. `progress` is 0..1 for timed stages and null while queueing. Stages are in `STAGE` (`process.js`).

## Units and topology

`Scheduler`, `Core` + `CpuQuota` (cpu.js), `ConnectionPool` + `Postgres` (database.js), `Process`, `Container`,
`LoadGenerator` and `Metrics` do not know about each other's internals. A topology wires them:

```js
const topology = { knobs: [/* extra Knob objects, e.g. k8s.replicas */], create: (world) => new MyTopology(world) };
// world: { sched, rng, config, metrics, onRespond, connectionLost(dropped, mode) }
```

It must provide `containers`, `database`, `start()`, `route(connection)` -> `{process}` or `{error, delayMs}` (called only
for new connections; keep-alive pins the rest), `reconfigure(config, changedKeys)`, `tick()` (every 100 ms), `trigger(action)`
-> boolean, `gauges()`, `snapshot()`. `ComposeTopology` (topology.js) is the reference and can be subclassed.

- `Container({sched, id, config, backend, onRespond, onExit})`: `start()`, `exit(reason, 'reset' | 'blackhole')`,
  `reconfigure(config)`, `checkMemory()`. `onExit(container, reason, dropped, mode)` decides about restarts and must
  forward `dropped` to `world.connectionLost`.
- Draining: set `process.accepting = false` (your `route()` must honour it); `process.connectionEpoch++` together with
  `process.connections = 0` closes its keep-alive connections. In-flight requests still finish.
- Health probes: `process.receive({ id, kind: 'async', ops: compileProgram(endpoint, layer), onDone(status) {} })`.
- A pooler such as PgBouncer is a `backend`: `connect()`, `disconnect()`, `begin(tx, resume)`, `exec(tx, ms, fn, arg)`,
  `end(tx)`. `begin` may return false and call `resume(tx)` later; drop queued entries whose `tx.process.alive` is false.
  `end` is only called for transactions that began.

## Model assumptions

One global parameter set (`MODEL` in calibration.js), fitted to all labs at once; nothing is tuned per scenario.

- One process runs one burst of Python at a time: event loop steps and threads queue FIFO for the GIL in 5 ms slices.
- The event loop is one FIFO ready queue; every I/O completion costs a callback pass and a task pass.
- A `def` request uses the threadpool twice (handler, then response validation) and holds its thread until the event
  loop has picked up the result.
- Every transaction is BEGIN, the held query, the 200-row query, ROLLBACK: four round trips that each need the loop.
- After idling the process pays extra CPU to get going, and a garbage collection pause stops it regularly. Both make requests
  bunch up, which is why async loses throughput well before 100% CPU (A7). Both are fitted explanations, not
  something the labs measured directly.
- Each in-flight request adds bookkeeping CPU and memory.
- Memory over the limit is paged and slows the process; over limit + `memory.swapMiB` the container is killed. The swap
  allowance is an assumption about Docker's default, and the OOM itself was never confirmed in A8.
- PostgreSQL has no CPU limit: the labs never got it near saturation.
- The fit also used four Kubernetes runs from B2, C1 and C2, so that a Pod can reuse the same parameters.

`calibration-report.js` lists every 實測 number a run is held against and `calibration-table.js` (generated by
`node play/sim/write-calibration-table.js`) the simulated ones.

`MODEL_GAPS` / `gapsFor(runId)` list where the model and the labs differ; show them next to the comparison.
Calibration tests compare the mean of seeds 1-3. Single seeds spread a few percent, up to about 20% in A5 with pool 20.

## Kubernetes (`k8s/`)

Same engine, another topology: Service, Pods, Deployment, probes, HPA and an optional PgBouncer, for chapters 3 and 4.

```js
import { createK8sSim, connectionBudget } from './sim/k8s/index.js';
const sim = createK8sSim({ k8s: { replicas: 2 }, load: { users: 100 } }, { seed: 1 });
```

| Export | Use |
| --- | --- |
| `createK8sSim(config, opts)`, `runK8sScenario(config, seconds, opts)` | `createSim` / `runScenario` with `k8sTopology` on top of `K8S_BASE` (1 core, no swap, no /healthz probe). |
| `K8S_KNOBS` | Extra knobs, sections `k8s`, `readiness`, `liveness`, `pgbouncer`, `hpa` and `db.reserved`. The full list is `[...KNOBS, ...K8S_KNOBS]`. |
| `K8S_SCENARIOS[id]` | `{ seconds, config, timeline?, measured }` for the runs of B1-B4 and C1-C3. |
| `K8S_MEASURED`, `measuredRps(id)`, `K8S_MODEL_GAPS`, `k8sGapsFor(id)` | Lab numbers with their source file; known differences. |
| `connectionBudget(sim.config)` | `(replicas + maxSurge) x workers x engines x (pool_size + max_overflow)` against `max_connections - reserved`, or against `MAX_CLIENT_CONN` with PgBouncer. Needs a full config. |

**Applying knobs.** Real Kubernetes rolls out every Pod template change. `k8s.applyMode: 'inPlace'` (default) is a shortcut
that changes running Pods at once; `'rollout'` behaves like the real thing. `server.workers`, `pool.engines`,
`pool.prewarm` and `pgbouncer.enabled` always roll out. With the HPA on, `k8s.replicas` is only the starting point.

**Actions** for `sim.trigger`: `rollout`, `rollback`, and per Pod (`podId` = Pod name, default the first Ready one)
`kill` (force delete), `deletePod` (graceful; `restart` is an alias), `crash` (container dies, same Pod restarts it).
`inject` works as before. An unknown Pod, no Pod at all or nothing to roll back to throws `RangeError`. To remove one
particular Pod, call `trigger({ type: 'deletePod', podId })` and `apply({ k8s: { replicas: n - 1 } })` without a `step` between.

**Snapshot.** `topology` keeps the core fields (container ids are Pod names, process ids `<pod>/w<n>`) and adds:

- `pods [{ name, containerId, revision, phase, status, ready, terminating, terminationProgress, ageMs, readyAt, restarts,
  lastReason, backoffLeftMs, connections, hpaCpuPct, memoryLimitMiB, probes: { readiness, liveness } }]`; a probe is
  `{ failures, lastOk, threshold, enabled }`. `status` is what `kubectl get pods` shows: `Pending`, `ContainerCreating`,
  `Running`, `CrashLoopBackOff`, `Terminating`. `connections` are the keep-alive connections pinned to the Pod.
- `service { endpoints: [pod names] }`, `node { cores, requested }`, `budget` (as `connectionBudget`)
- `deployment { replicas, ready, updated, updatedReady, old, revision, canRollback, strategy, maxSurge, maxUnavailable,
  rollout: { status: 'complete' | 'progressing' | 'deadline_exceeded', startedAt, finishedAt, lastProgressAt, elapsedMs, progress } }`
- `hpa { enabled, min, max, targetCpuPct, scaleUpAbovePct, utilizationPct, current, desired, reason, lastSyncAt }`;
  `reason`: `no_metrics`, `within_tolerance`, `above_target`, `below_target`
- `pgbouncer { enabled, clients, maxClientConn, servers, active, maxServers, waiting, maxWaitMs, refused }`

**Bucket** additions: `podsDesired`, `podsReady`, `podsUpdated`, `podsTotal`, `podsTerminating`, `podsCrashLooping`,
`serviceEndpoints`, `containerRestarts`, `hpaDesired`, `hpaCpuPct` (0 while unknown), `pgbouncerClients`,
`pgbouncerServers`, `pgbouncerActive`, `pgbouncerWaiting`.

**Failure types** are the core's. There is no 502 or 503: the labs have no HTTP proxy in front of the Pods.

**Event types**: `pod_created`, `pod_ready`, `pod_not_ready`, `pod_terminating`, `pod_deleted`, `container_stopped`,
`liveness_failed`, `restart`, `startup_failed`, `oom`, `killed`, `crashed`, `grace_period_exceeded`, `rollout_started`,
`rollout_finished {ms}`, `rollout_deadline_exceeded`, `hpa_scaled {from, to, utilizationPct}`. Pod events carry `pod`.

### Model assumptions

- `K8S_MODEL` is one more global set, fitted to phases B and C only. Phase A keeps `MODEL`. Nothing is tuned per run.
- Pods use a finer event loop (`Container` option `env.asyncio`): finished I/O is only noticed between loop passes, and a
  request woken by the connection pool can lose its connection to a newcomer, as in SQLAlchemy's asyncio queue.
  Phase A does not use it, because its fit was made without.
- A Service picks a random endpoint per connection; keep-alive then pins it. If every endpoint is gone, new connections
  are answered about once per second and otherwise time out. The labs show those numbers; that a kernel ICMP rate limit
  causes them is an inference.
- Probes run through the same event loop as requests. `/readyz` needs a connection from the pool, `/healthz` does not.
- A Pod whose event loop is stuck when SIGTERM arrives cannot close its idle connections; they are reset at exit.
- Once a deleted Pod's IP is gone, requests on it hang until the client times out (60 s, B4).
- One node. Pods do not slow each other down, and PgBouncer and PostgreSQL never run out of CPU.

Core additions made for this layer, off or unchanged for phase A: `Container({ env })` with `COMPOSE_ENV` as default,
`PassQueue`, `ConnectionPool({ onWake })`, `Postgres({ jitterMs, tripAdjustMs })`, and `route()` may return
`{ retryMs }` or `{ error, delayMs: Infinity }`. `CpuQuota.run` also no longer pauses a process that uses exactly its limit.
