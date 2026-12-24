/** Where the requests are stuck right now, from the last second's averages: what matters most in the first sentence, then what else there is to it. DOM-free. */
import { formatNumber } from './format.js';
import { narrateK8s } from './narrate-k8s.js';
import { containerBudget } from './nodes/budget.js';

/** @returns {{ kind: string, text: string }} `kind` changes only when the diagnosis does */
export function narrate({ snapshot, bucket, config, phase }) {
  const cluster = snapshot.topology.deployment && phase !== 'idle' && bucket ? narrateK8s({ snapshot, bucket, config }) : null;
  if (cluster) return cluster;
  const down = snapshot.topology.containers.find((c) => c.state !== 'running');
  if (down && snapshot.topology.containers.length === 1) {
    const { needs, limit, fits } = containerBudget(config);
    if (down.exitReason === 'startup_failed' && !fits) {
      const { workers } = config.server;
      return { kind: 'startup', text: `容器起不來：${workers > 1 ? `${formatNumber(workers)} 個 worker ` : ''}要 ${formatNumber(needs)} 條連線，PostgreSQL 只給 ${formatNumber(limit)} 條。把 \`pool_size\` 調小${workers > 1 ? '，或拿掉一個 worker' : '，或把 `max_connections` 加大'}。` };
    }
    return { kind: 'down', text: '容器不在了。所有請求都失敗，直到有人把它重新啟動。' };
  }
  if (phase === 'idle' || !bucket) return { kind: 'idle', text: '按「執行」開始送流量。執行中也可以改旋鈕。' };
  const blocked = snapshot.topology.containers.flatMap((c) => c.processes).find((p) => p.loop.blocked && p.loop.lagMs > 60);
  if (blocked) {
    return { kind: 'blocked', text: `event loop 被 \`time.sleep\` 卡住。${formatNumber(bucket.inflight)} 個請求都在等它，CPU 只有 ${formatNumber(bucket.cpuPct)}%。` };
  }
  const n = (value) => formatNumber(value);
  const queues = [
    { kind: 'threads', size: bucket.threadsQueued, text: `threadpool 的 ${n(bucket.threadsTotal)} 條全部有人用，${n(bucket.threadsQueued)} 個請求在門口排隊。` },
    { kind: 'pool', size: bucket.poolWaiting, text: `連線池的 ${n(bucket.poolTotal)} 條都借出去了，${n(bucket.poolWaiting)} 個請求在等連線。` },
    { kind: 'loop', size: bucket.loopQueued, text: `${n(bucket.loopQueued)} 個請求在等 event loop 輪到自己，CPU ${n(bucket.cpuPct)}%。` },
  ].sort((a, b) => b.size - a.size);
  if (snapshot.topology.containers.some((c) => c.memoryDemandMiB > c.memoryLimitMiB)) { // each container has its own limit
    return { kind: 'memory', text: `記憶體已經超過上限 ${n(config.memory.limitMiB)} MiB，整個服務都變慢了。` };
  }
  const cpuFull = bucket.cpuPct >= 90 * snapshot.topology.containers.reduce((sum, c) => sum + c.processes.length, 0);
  if (queues[0].size >= 5) {
    const extra = cpuFull && queues[0].kind !== 'loop' ? ` CPU 也到 ${n(bucket.cpuPct)}% 了。` : '';
    return { kind: queues[0].kind, text: queues[0].text + extra };
  }
  if (bucket.attackerCpuPct >= 95 * config.load.processes) {
    return { kind: 'attacker', text: `Locust 自己的 CPU 滿了（${n(bucket.attackerCpuPct)}%）：現在量到的是壓測工具，不是服務。` };
  }
  if (bucket.inflight < 0.5 && snapshot.requests.length === 0) return { kind: 'quiet', text: '目前沒有請求在處理。' };
  return { kind: 'clear', text: `沒有明顯的隊伍。${n(bucket.inflight)} 個請求進行中，大多在等待，event loop 有空。` };
}

/** 'A。B。' to ['A。', 'B。']. */
export function splitSentence(text) {
  const at = text.indexOf('。') + 1;
  return at > 0 ? [text.slice(0, at), text.slice(at).trim()] : [text, ''];
}
