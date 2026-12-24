/** What a cluster adds to the one-line diagnosis: rollouts, Pods that cannot start, connections that stay put. DOM-free. */
import { formatNumber } from './format.js';

const n = (value) => formatNumber(value);
const cores = (value) => formatNumber(value, Number.isInteger(value) ? 0 : 1);

/** Requests that no running Pod holds: refused and retrying, or sent to a Pod that is gone. */
export function strandedRequests(snapshot) {
  const alive = new Set(snapshot.topology.containers.filter((c) => c.state === 'running').flatMap((c) => c.processes.map((p) => p.id)));
  return snapshot.requests.filter((req) => !alive.has(req.processId));
}

/** Connections of the Pods that are shutting down: until they are gone they count as well. */
export function closingConnections({ pods, containers }, viaPgbouncer = false) {
  const closing = new Set(pods.filter((pod) => pod.terminating && pod.viaPgbouncer === viaPgbouncer).map((pod) => pod.name));
  return containers.filter((c) => closing.has(c.id)).flatMap((c) => c.processes).filter((p) => p.alive).flatMap((p) => p.pools).reduce((sum, pool) => sum + pool.open, 0);
}

/**
 * A new Pod that did not get its connections: how many it wants, how many are left now, and how many the Pods hold that are
 * shutting down. `enough`: by now it would work, it only has not tried again yet.
 */
export function connectionShortage(topology, config) {
  if (config.pgbouncer.enabled) return null;
  const left = Math.max(0, topology.database.maxConnections - topology.database.connections);
  const needs = topology.budget.perPod;
  return { needs, left, enough: left >= needs, closing: closingConnections(topology) };
}

/** When the kubelet starts a container again, in words. */
export const nextTry = ({ backoffLeftMs }) => (backoffLeftMs > 0 ? `${n(Math.ceil(backoffLeftMs / 1000))} 秒後再試` : '正在再試一次');

/** @returns {{ kind: string, text: string } | null} null: nothing special about the cluster, look inside the Pods */
export function narrateK8s({ snapshot, bucket, config }) {
  const { pods, deployment, hpa, pgbouncer, service } = snapshot.topology;
  const live = pods.filter((p) => !p.terminating);
  const ready = live.filter((p) => p.ready);
  const stranded = strandedRequests(snapshot).filter((req) => req.stageAgeMs > 1500 && !req.probe).length * snapshot.sampleRate;
  const hanging = `有 ${n(stranded)} 個請求連到消失的 Pod 或沒有人回應，要等到用戶端逾時（${n(config.load.timeoutMs / 1000)} 秒）才會放手。`;
  const broke = live.find((p) => !p.ready && p.lastReason === 'startup_failed');
  if (broke) {
    const shortage = connectionShortage(snapshot.topology, config);
    const held = shortage?.closing > 0 ? `（關閉中的 Pod 還佔著 ${n(shortage.closing)} 條）` : '';
    const why = shortage ? `它要 ${n(shortage.needs)} 條連線，資料庫只剩 ${n(shortage.left)} 條${held}` : 'PgBouncer 收不下它的連線';
    const serving = ready.length > 0 && bucket.rps > 0 && bucket.failRps === 0;
    const others = stranded >= 5 ? hanging : serving ? `其他 ${ready.length} 個 Pod 照常服務，所以看不到失敗。` : '';
    if (shortage?.enough) return { kind: 'retry', text: `\`${broke.name}\` 剛才連線不夠，沒有起來；現在有位子了，${nextTry(broke)}。${others}` };
    return deployment.rollout.status === 'deadline_exceeded'
      ? { kind: 'deadline', text: `換版卡死了（\`ProgressDeadlineExceeded\`）：新 Pod 起不來，${why}。${others}` }
      : { kind: 'startup', text: `\`${broke.name}\` 起不來：${why}。${others}` };
  }
  if (stranded >= 5 && ready.length > 0) {
    return { kind: 'stranded', text: `有 ${ready.length} 個 Pod Ready，但${hanging}` };
  }
  const pending = live.filter((p) => p.status === 'Pending');
  if (pending.length > 0) {
    const { node } = snapshot.topology;
    return { kind: 'pending', text: `\`${pending[0].name}\` 停在 \`Pending\`：機器有 ${cores(node.cores)} 核，\`requests.cpu\` 已經佔掉 ${cores(node.requested)} 核，放不下它要的 ${cores(config.k8s.cpuRequest)} 核。` };
  }
  if (service.endpoints.length === 0 && ready.length === 0 && live.some((p) => p.readyAt === null)) {
    return { kind: 'no-endpoint', text: `新的 Pod 還在啟動，Service 後面沒有 Ready 的 Pod。${stranded >= 5 ? hanging : '新連線都會被拒絕。'}` };
  }
  if (service.endpoints.length === 0) {
    const pinned = pods.reduce((sum, p) => sum + p.connections, 0);
    return pinned > 0
      ? { kind: 'no-endpoint', text: `沒有 Ready 的 Pod，新連線進不來。早就建立的 ${n(pinned)} 條 keep-alive 連線還留在 Pod 上。` }
      : { kind: 'no-pod', text: 'Service 後面一個 Pod 都沒有，所有請求都失敗。' };
  }
  if (deployment.rollout.status === 'progressing') {
    const stopping = pods.some((p) => p.terminating);
    const text = deployment.strategy === 'Recreate'
      ? '換版中：舊 Pod 全部停掉之後，才會建立新的。'
      : `換版中：${deployment.updatedReady} / ${deployment.replicas} 個新 Pod Ready。${stopping ? '舊 Pod 正在關，等它把手上的請求做完。' : '新的 Ready 了，才會停一個舊的。'}`;
    return { kind: 'rollout', text };
  }
  if (pgbouncer.enabled && pgbouncer.clients >= pgbouncer.maxClientConn) {
    return { kind: 'pgbouncer-full', text: `PgBouncer 收滿了 ${n(pgbouncer.maxClientConn)} 條 client 連線（\`MAX_CLIENT_CONN\`），再來的連線會被拒絕。` };
  }
  if (pgbouncer.enabled && pgbouncer.waiting >= 5) {
    return { kind: 'pgbouncer', text: `PgBouncer 的 ${n(pgbouncer.maxServers)} 條 server 連線都在忙，${n(pgbouncer.waiting)} 個交易在它門口排隊。Pod 的 CPU 只有 ${n(bucket.cpuPct / Math.max(1, ready.length))}%。` };
  }
  if (ready.length > 1) {
    const total = ready.reduce((sum, p) => sum + p.connections, 0);
    const least = ready.reduce((a, b) => (b.connections < a.connections ? b : a));
    if (total >= 20 && least.connections < (0.35 * total) / ready.length) {
      const average = hpa.enabled && hpa.utilizationPct !== null ? `HPA 只看平均：${n(hpa.utilizationPct)}%。` : '';
      return { kind: 'sticky', text: `\`${least.name}\` 已經 Ready，但只有 ${n(least.connections)} 條連線；舊連線留在原來的 Pod，不會搬過來。${average}` };
    }
  }
  const booting = live.find((p) => p.status === 'ContainerCreating' || (p.phase === 'Running' && p.readyAt === null));
  if (booting && ready.length > 0) return { kind: 'booting', text: `${hpa.enabled && hpa.reason === 'above_target' ? `HPA 看到平均 CPU ${n(hpa.utilizationPct)}%，超過目標 ${n(hpa.targetCpuPct)}%，把 Pod 加到 ${n(hpa.current)} 個。` : ''}\`${booting.name}\` 正在啟動。Ready 之後，Service 才會把新連線分給它。` };
  const down = snapshot.topology.containers.find((c) => c.state !== 'running');
  if (down && ready.length > 0) return { kind: 'restarting', text: `\`${down.id}\` 的容器停了，kubelet 會把它重啟。新連線先由其他 Pod 接。` };
  return null;
}
