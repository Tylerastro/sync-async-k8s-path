import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fullConfig } from '../missions/k8s-runs.js';
import { createK8sSim, K8S_SCENARIOS } from '../sim/k8s/index.js';
import { narrate } from './narrate.js';

/** The sentence on screen `seconds` into a scenario, with an optional one-off action on the way. */
function sentence(id, seconds, { at, action } = {}) {
  const sim = createK8sSim(K8S_SCENARIOS[id].config, { seed: 1 });
  if (action) {
    sim.step(at * 1000);
    sim.trigger(action);
  }
  sim.step((seconds - (at ?? 0)) * 1000);
  return narrate({ snapshot: sim.snapshot(), bucket: sim.metrics().at(-1), config: fullConfig(id), phase: 'running' });
}

test('memory is compared per container, not summed over the Pods', () => {
  assert.notEqual(sentence('c2_q_direct', 25).kind, 'memory');
});

test('PgBouncer is named when transactions queue at it', () => {
  assert.equal(sentence('c2_s_pgb20', 20).kind, 'pgbouncer');
});

test('a surge Pod without connections is explained as a stuck rollout', () => {
  const { text } = sentence('b4_deadlock', 100, { at: 30, action: { type: 'rollout' } });
  assert.match(text, /ProgressDeadlineExceeded.*100 條連線/);
});

test('a Pod that failed for lack of connections is not said to lack them when they are free again', () => {
  const sim = createK8sSim(K8S_SCENARIOS.b4_rolling.config, { seed: 1 });
  sim.step(30_000);
  sim.trigger({ type: 'rollout' });
  const kinds = new Set();
  for (let i = 0; i < 60; i++) {
    sim.step(500);
    const { kind, text } = narrate({ snapshot: sim.snapshot(), bucket: sim.metrics().at(-1), config: fullConfig('b4_rolling'), phase: 'running' });
    kinds.add(kind);
    const [, needs, left] = /它要 (\d+) 條連線，資料庫只剩 (\d+) 條/.exec(text) ?? [];
    if (needs) assert.ok(Number(left) < Number(needs), text);
    if (kind === 'retry') assert.match(text, /現在有位子了，(\d+ 秒後再試|正在再試一次)/);
  }
  assert.ok(kinds.has('startup') && kinds.has('retry'), [...kinds].join());
});

test('nobody is said to be served while requests hang', () => {
  const sim = createK8sSim({ load: { users: 200 }, k8s: { replicas: 4 } }, { seed: 1 });
  sim.step(10000);
  sim.apply({ db: { maxConnections: 90 } }); // two of the four Pods cannot start any more
  const config = fullConfig('c1_pods4', { db: { maxConnections: 90 } });
  let hanging = 0;
  for (let i = 0; i < 40; i++) {
    sim.step(500);
    const snapshot = sim.snapshot();
    const bucket = sim.metrics().at(-1);
    const { text } = narrate({ snapshot, bucket, config, phase: 'running' });
    if (/照常服務/.test(text)) assert.ok(bucket.rps > 0 && bucket.failRps === 0, text);
    if (/起不來/.test(text) && /逾時/.test(text)) {
      hanging++;
      assert.doesNotMatch(text, /照常服務/);
    }
  }
  assert.ok(hanging > 0, 'the case did not come up');
});

test('while all old Pods are gone and no new one is Ready, both are said', () => {
  const { kind, text } = sentence('b4_recreate', 37, { at: 30, action: { type: 'rollout' } });
  assert.equal(kind, 'no-endpoint');
  assert.match(text, /還在啟動.*逾時（60 秒）/);
});

/** The sentence `seconds` after a change of a small cluster. */
function after(start, patch, seconds) {
  const sim = createK8sSim(start, { seed: 1 });
  sim.step(5000);
  if (patch) sim.apply(patch);
  sim.step(seconds * 1000);
  const config = fullConfig('c1_pods2', { ...start, ...patch });
  return narrate({ snapshot: sim.snapshot(), bucket: sim.metrics().at(-1), config, phase: 'running' });
}

test('a Pod that does not fit on the machine is explained with the numbers of the scheduler', () => {
  const { kind, text } = after({ load: { users: 20 }, k8s: { replicas: 2, nodeCores: 2 } }, { k8s: { replicas: 3 } }, 2);
  assert.equal(kind, 'pending');
  assert.match(text, /機器有 2 核.*佔掉 2 核.*要的 1 核/);
});

test('a full PgBouncer is named by its own limit', () => {
  const { kind, text } = after({ load: { users: 20 }, k8s: { replicas: 1 }, pool: { size: 10 }, pgbouncer: { enabled: true, maxClientConn: 20 } }, null, 5);
  assert.equal(kind, 'pgbouncer-full');
  assert.match(text, /20 條 client 連線/);
});
