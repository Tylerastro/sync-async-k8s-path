/** Headings of the Kubernetes knobs, and the charts that only a cluster has. */
import { registerChart, registerKnobGroup } from './registry.js';

registerKnobGroup('k8s', { label: 'Deployment', order: 25 });
registerKnobGroup('readiness', { label: 'readinessProbe', order: 26 });
registerKnobGroup('liveness', { label: 'livenessProbe', order: 27 });
registerKnobGroup('pgbouncer', { label: 'PgBouncer', order: 45 });
registerKnobGroup('hpa', { label: 'HPA', order: 28 });

const inCluster = (state) => state.topology === 'k8s';

/** CPU of every Pod, from the processes in a bucket ('<pod>/w0'). */
function podCpu(bucket) {
  const pods = new Map();
  for (const { id, cpuPct } of bucket.processes) {
    const pod = id.split('/')[0];
    pods.set(pod, (pods.get(pod) ?? 0) + cpuPct);
  }
  return [...pods.values()];
}
const extreme = (pick) => (bucket) => {
  const values = podCpu(bucket);
  return values.length === 0 ? null : pick(...values);
};
const failed = (...types) => (bucket) => types.reduce((sum, type) => sum + (bucket.failures[type] ?? 0), 0);

registerChart({
  id: 'pods',
  title: 'Pod',
  series: [{ label: 'Ready', color: '--ok', get: (b) => b.podsReady }, { label: '想要', color: '--muted', get: (b) => b.podsDesired }],
  floor: 4,
  sandbox: true,
  when: inCluster,
});
registerChart({
  id: 'podcpu',
  title: 'Pod CPU',
  unit: '%',
  series: [{ label: '最忙', color: '--series', get: extreme(Math.max) }, { label: '最閒', color: '--muted', get: extreme(Math.min) }],
  floor: 110,
  sandbox: true,
  when: inCluster,
});
registerChart({
  id: 'hpa',
  title: 'HPA 看到的平均 CPU',
  unit: '%',
  series: [{ label: '平均', color: '--amber', get: (b) => (b.hpaCpuPct > 0 ? b.hpaCpuPct : null) }],
  floor: 100,
  limit: (config) => ({ value: config.hpa.targetCpuPct, label: '目標' }),
  sandbox: true,
  when: inCluster,
});
registerChart({
  id: 'failtypes',
  title: '失敗',
  series: [
    { label: '斷線', color: '--bad', get: failed('connection_refused', 'connection_reset') },
    { label: '逾時', color: '--violet', get: failed('timeout') },
    { label: '500', color: '--amber', get: failed('http_500_pool_timeout', 'http_500_db_refused') },
  ],
  floor: 5,
  sandbox: true,
  when: inCluster,
});
registerChart({
  id: 'pgbouncer',
  title: 'PgBouncer',
  series: [{ label: '排隊', color: '--violet', get: (b) => b.pgbouncerWaiting }, { label: '在忙', color: '--muted', get: (b) => b.pgbouncerActive }],
  floor: 20,
  sandbox: true,
  when: inCluster,
});
