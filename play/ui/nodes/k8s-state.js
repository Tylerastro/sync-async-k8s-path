/** What the cluster is doing, in words and in one word per model. Everything comes from the snapshot and the buckets. DOM-free. */
import { formatNumber } from '../format.js';
import { connectionShortage, nextTry } from '../narrate-k8s.js';

/** Why a container ended, as `kubectl describe` would tell it. */
const REASONS = {
  startup_failed: '啟動失敗',
  oom: 'OOMKilled，記憶體超過上限',
  crashed: '程式自己結束了',
  killed: '被強制終止',
  liveness: 'livenessProbe 失敗，kubelet 重啟了它',
  redeploy: '資料庫重啟，跟著重連',
  grace_period_exceeded: '收尾時間到了還沒做完',
  deleted: 'Pod 被刪除',
};
export const reasonText = (reason) => REASONS[reason] ?? null;

/**
 * The state of a Pod. `id` picks the model:
 * pending | creating | booting | ready | notready | restarting | crashloop | terminating
 * `text` is what `kubectl get pods` shows, `short` fits on a label, `note` says what it means for the traffic.
 */
export function podState(pod, container) {
  if (pod.terminating) return { id: 'terminating', tone: 'off', text: 'Terminating', short: '關閉中', note: pod.connections > 0 ? '新連線不再過來，手上的請求還會做完' : '正在收尾，等一下就會消失' };
  if (pod.status === 'CrashLoopBackOff') {
    const left = Math.ceil(pod.backoffLeftMs / 1000);
    return { id: 'crashloop', tone: 'bad', text: `CrashLoopBackOff，${left} 秒後再試`, short: `${left} 秒後再試`, note: `${reasonText(pod.lastReason) ?? '容器一直起不來'}。每失敗一次，等的時間就加倍` };
  }
  if (pod.status === 'Pending') return { id: 'pending', tone: 'bad', text: 'Pending，機器放不下', short: 'Pending', note: '`requests.cpu` 加起來超過機器的核心數，排程器找不到位子' };
  if (pod.status === 'ContainerCreating') return { id: 'creating', tone: 'busy', text: 'ContainerCreating', short: '建立中', note: '容器正在建立，還不能接連線' };
  if (pod.ready) return { id: 'ready', tone: 'ok', text: 'Ready', short: 'Ready', note: 'Service 會把新連線分給它' };
  if (container && container.state !== 'running' && pod.restarts > 0) return { id: 'restarting', tone: 'bad', text: `重啟中（第 ${pod.restarts} 次）`, short: '重啟中', note: reasonText(pod.lastReason) ?? '容器結束了，kubelet 正在重啟它' };
  if (pod.probes?.readiness.enabled && pod.probes.readiness.failures >= pod.probes.readiness.threshold) return { id: 'notready', tone: 'warn', text: 'NotReady', short: 'NotReady', note: '沒有新連線了，早就連著的還留在上面' };
  return { id: 'booting', tone: 'busy', text: '啟動中，還沒 Ready', short: '啟動中', note: 'Python 起來了，等 readinessProbe 通過' };
}

/** 'old' or 'new' while two revisions exist side by side, otherwise null. */
export function revisionOf(pod, deployment) {
  if (deployment.old === 0) return null;
  return pod.revision === deployment.revision ? 'new' : 'old';
}

/** A Pod that could not open its pools: { text, tone } with what it wants and what is left, or that it only has to try again. */
export function shortageOf(view, pod) {
  if (pod.lastReason !== 'startup_failed' || pod.ready || pod.terminating) return null;
  const shortage = connectionShortage(view.topo, view.config);
  if (!shortage) return { tone: 'bad', text: 'PgBouncer 收不下它的連線' };
  if (shortage.enough) return { tone: 'warn', text: `剛才連線不夠，現在有了，${nextTry(pod)}` };
  return { tone: 'bad', text: `要 ${formatNumber(shortage.needs)} 條連線，只剩 ${formatNumber(shortage.left)}` };
}

/** The rollout in a few words, or null when there has not been one for a while. */
export function rolloutText({ rollout, updatedReady, replicas }, now) {
  if (rollout.startedAt === null) return null;
  const took = formatNumber((rollout.elapsedMs ?? 0) / 1000);
  if (rollout.status === 'deadline_exceeded') return { tone: 'bad', text: `換版卡住，${took} 秒`, long: `ProgressDeadlineExceeded：${took} 秒了還沒換完` };
  if (rollout.status === 'progressing') return { tone: 'busy', text: `換版 ${updatedReady} / ${replicas}`, long: `換版中，新的 ${updatedReady} / ${replicas} 個 Ready，${took} 秒` };
  return now - rollout.finishedAt < 40000 ? { tone: 'ok', text: `換好了，${took} 秒`, long: `換版完成，花了 ${took} 秒` } : null;
}

export const HPA_REASON = {
  no_metrics: '還沒有 CPU 數據',
  within_tolerance: '在容忍範圍內，不動',
  above_target: '高於目標，要加',
  below_target: '低於目標，等穩定窗過了才減',
};

/**
 * The last time the HPA changed the number of Pods: { from, to, t (simulated ms), at (page ms) }, or null.
 * The engine applies a decision at once, so it shows as a jump of `current` between two frames.
 */
export function lastScaling(view) {
  const { hpa } = view.topo;
  const seen = view.memo('scaling', () => ({ current: null, last: null, lost: 0 }));
  if (!hpa.enabled) {
    seen.current = null;
    return null;
  }
  if (seen.current !== null && hpa.current !== seen.current && view.snapshot.t > 0) seen.last = { from: seen.current, to: hpa.current, t: view.snapshot.t, at: view.time };
  seen.current = hpa.current;
  return seen.last;
}

/** How long a scaling stays marked: long enough to be seen at any speed. */
export const scalingNow = (view) => {
  const last = lastScaling(view);
  return last && (view.time - last.at < 3500 || view.snapshot.t - last.t < 4000) ? last : null;
};

const FAILURES = {
  connection_refused: '拒絕',
  connection_reset: '切斷',
  timeout: '逾時',
  http_500_pool_timeout: '500',
  http_500_db_refused: '500',
  dns_error: '找不到',
};

/** Failed requests of this run by name, from every bucket and not only the ones a frame happens to end with. */
const totals = { token: null, map: new Map(), on: null };

export function failureTotals(view) {
  const { engine } = view.session;
  if (totals.on !== engine) {
    totals.on = engine;
    totals.map = new Map();
    engine.onFrame((frame) => {
      if (frame.token !== totals.token) Object.assign(totals, { token: frame.token, map: new Map() });
      for (const bucket of frame.buckets) {
        for (const [type, count] of Object.entries(bucket.failures)) {
          const name = FAILURES[type] ?? type;
          totals.map.set(name, (totals.map.get(name) ?? 0) + count);
        }
      }
    });
  }
  return [...totals.map].map(([name, count]) => ({ name, count }));
}
