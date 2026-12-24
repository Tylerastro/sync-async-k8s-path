/**
 * A Pod: a tray with the app's processes in it, standing on the machine. Its state shows without reading:
 *   gate at the entrance    readiness: open, or a bar across while the Service sends nothing new
 *   walls                   wood; slate for the old revision during a rollout; red while the container keeps failing; low and
 *                           pale while it is made or taken down
 *   flag                    the new revision, while an old one still exists
 *   a crate beside the machine    Pending: nobody has unpacked it, there is no room
 */
import { mayChange, mayTrigger } from '../canvas/offers.js';
import { formatNumber } from '../format.js';
import { removePod } from './replicas.js';
import { registerNodeKind } from '../registry.js';
import { workerWarning } from './budget.js';
import { addBlock, describeAdd } from './handler-program.js';
import { podDetail, podPlaces } from './k8s-layout.js';
import { podState, reasonText, revisionOf, shortageOf } from './k8s-state.js';
import { loopState, poolOf, processFigures } from './process-model.js';
import { levelOf, percent } from '../canvas/gauge.js';

/** More labels fit, and cover less of the Pod behind them, when they leave out what all of them have in common. */
const crowded = (view) => view.topo.pods.length > 3;
const titleOf = (view, node) => (crowded(view) ? node.id.replace(/^app-/, '') : node.id);
// As of the last rebuild: a newer snapshot may already have lost this Pod.
const podOf = (view, node) => node.pod;
const containerOf = (view, node) => node.container;
const stateOf = (view, node) => podState(podOf(view, node), containerOf(view, node));
const cpuOf = (view, container) => (container?.processes ?? []).reduce((sum, p) => sum + view.cpuOf(p.id), 0);
const processesOf = (view, node) => {
  const container = containerOf(view, node);
  return container?.state === 'running' ? container.processes : [];
};
const queueOf = (view, processes) => processes.reduce((sum, p) => sum + p.threads.queued + (poolOf(view, p)?.waiting ?? 0) + p.loop.queued, 0);

/**
 * Connections stay where they were made: after a scale-up or a rollout one Pod has them all and the next one none. Their
 * number then stands in the Pod's own label, where nobody can take it for the Pod's next to it.
 */
function uneven(view) {
  const counts = view.topo.pods.filter((pod) => pod.ready && !pod.terminating).map((pod) => pod.connections);
  return Math.max(...counts) > 10 && Math.max(...counts) > 1.6 * Math.min(...counts);
}

/** Probes that fail now, in words. A few always fail while the app starts; that is not news. */
function failingProbes(view, pod) {
  if (pod.phase !== 'Running' || pod.readyAt === null || view.snapshot.t - pod.readyAt < 5000) return [];
  return ['readiness', 'liveness'].map((name) => ({ name, ...pod.probes[name] })).filter((p) => p.enabled && p.failures > 0).map((p) => `${p.name} ${p.failures} / ${p.threshold}`);
}

registerNodeKind({
  id: 'pod',
  order: 40,
  runsHandler: true,
  instances(view) {
    if (view.topology !== 'k8s') return [];
    const { pods, containers } = view.topo;
    const places = podPlaces(view);
    const detail = podDetail(view);
    return pods.map((pod) => ({ id: pod.name, detail, slot: places.get(pod.name), pending: pod.status === 'Pending', on: 'machine', pod, container: containers.find((c) => c.id === pod.name) }));
  },
  chip(view, node) {
    const pod = podOf(view, node);
    const state = stateOf(view, node);
    const processes = processesOf(view, node);
    const cpu = cpuOf(view, containerOf(view, node));
    const blocked = processes.some((p) => loopState(view, p) === 'blocked');
    const waiting = queueOf(view, processes);
    const title = titleOf(view, node);
    if (state.id === 'terminating') return { title, figure: pod.connections > 0 ? `關閉中，剩 ${formatNumber(pod.connections)} 條` : '關閉中', status: 'off', note: state.note };
    const failing = failingProbes(view, pod);
    // A full Pod has room for them inside.
    if (failing.length > 0 && node.detail !== 'full' && !crowded(view)) return { title, figure: state.id === 'ready' ? failing.at(-1) : [state.short, ...failing.filter((text) => text.startsWith('liveness'))].join('，'), status: state.id === 'ready' ? 'warn' : state.tone, note: `探針失敗：${failing.join('，')}` };
    const pinned = `${formatNumber(pod.connections)} 條`;
    if (state.id !== 'ready') {
      const shortage = shortageOf(view, pod);
      return { title, figure: pod.connections > 0 && node.detail !== 'full' ? `${state.short}，還有 ${pinned}` : state.short, status: shortage?.tone ?? state.tone, note: shortage?.text ?? state.note };
    }
    return {
      title,
      figure: blocked ? '卡住了' : pinned,
      priority: uneven(view),
      status: blocked ? 'bad' : waiting > 5 ? 'warn' : 'ok',
      note: `Ready，CPU ${formatNumber(cpu)}%${blocked ? '，event loop 被卡住' : waiting > 5 ? `，${formatNumber(waiting)} 個請求在排隊` : ''}`,
    };
  },
  drops: [{
    id: 'append',
    accepts: (payload) => payload.kind === 'new-block',
    preview: (payload, view) => `${describeAdd(view.session, payload.item)}，每個 Pod 都一樣`,
    drop: (payload, view) => addBlock(view.session, payload.item),
  }, {
    id: 'worker',
    accepts: (payload, view) => payload.kind === 'worker' && view.config.server.workers < 4,
    preview: (payload, view) => `每個 Pod 的 workers ${view.config.server.workers} 改成 ${view.config.server.workers + 1}，會換版${workerWarning(view.config, view.topology)}`,
    drop: (payload, view) => view.session.set('server.workers', view.config.server.workers + 1),
  }],
  remove(view, node) {
    if (!mayChange(view.state, 'k8s.replicas') || podOf(view, node).terminating) return null;
    return { label: '移除這個 Pod（replicas 減 1）', run: () => removePod(view.session, node.id), reason: view.config.hpa.enabled ? 'HPA 開著，Pod 數由它決定。要自己控制，先把 HPA 關掉。' : null };
  },
  about: '一個 Pod 裡跑一個 app 容器。readinessProbe 通過，Service 才會把**新**連線送進來；已經連著的 keep-alive 連線不受影響。',
  busy: (view, node) => node.pod.connections > 0,
  figures(view, node) {
    const pod = podOf(view, node);
    const container = containerOf(view, node);
    const state = stateOf(view, node);
    const processes = processesOf(view, node);
    const cpu = cpuOf(view, container);
    const revision = revisionOf(pod, view.topo.deployment);
    const { readiness, liveness } = pod.probes;
    const shortage = shortageOf(view, pod);
    const probe = (label, { failures, threshold, enabled, lastOk }) => ({ label, value: !enabled ? '沒開' : failures > 0 ? `連續失敗 ${failures} / ${threshold}` : lastOk === null ? '還沒檢查' : '通過', tone: enabled && failures > 0 ? 'bad' : 'plain' });
    return [
      { label: '狀態', value: state.text, tone: state.tone, brief: { label: '', value: state.short }, ...(processes.length === 0 || state.tone === 'bad' ? { gauge: { value: state.short, more: '', level: state.tone === 'bad' ? 'full' : state.tone === 'warn' || state.tone === 'busy' ? 'warn' : 'off' } } : {}) },
      ...(pod.terminating ? [{ label: '關閉的時間', value: `第 ${formatNumber(pod.terminationProgress * view.config.k8s.graceSec)} 秒，最多 ${formatNumber(view.config.k8s.graceSec)} 秒`, share: pod.terminationProgress, tone: 'off', brief: { label: '', value: `第 ${formatNumber(pod.terminationProgress * view.config.k8s.graceSec)} 秒` } }] : []),
      ...(shortage ? [{ label: '起不來的原因', value: shortage.text, tone: shortage.tone, brief: { label: '', value: shortage.tone === 'warn' ? '等著再試' : '連線不夠' } }] : []),
      { label: '連線', value: `${formatNumber(pod.connections)} 條`, share: pod.connections / Math.max(1, view.topo.attacker.users), brief: { value: formatNumber(pod.connections) } },
      { label: 'CPU', value: `${formatNumber(cpu)}% / ${formatNumber(100 * view.config.server.cpuLimit)}%`, share: cpu / (100 * view.config.server.cpuLimit), tone: 'warn', brief: { value: `${formatNumber(cpu)}%` }, ...(processes.length > 0 ? { gauge: { value: `${formatNumber(cpu)}%`, more: `上限 ${formatNumber(100 * view.config.server.cpuLimit)}%`, level: levelOf(cpu / (100 * Math.min(view.config.server.cpuLimit, Math.max(1, processes.length)))) } } : {}) },
      ...processes.flatMap((process, i) => processFigures(view, process, processes.length > 1 ? `w${i} ` : '')),
      ...(processes.length > 0 ? [{ label: '記憶體', value: `${formatNumber(container.memoryMiB)} / ${formatNumber(pod.memoryLimitMiB)} MiB`, share: container.memoryMiB / pod.memoryLimitMiB, tone: container.memoryMiB > 0.9 * pod.memoryLimitMiB ? 'bad' : 'ok', minor: true, gauge: { value: percent(container.memoryMiB / pod.memoryLimitMiB), more: `${formatNumber(container.memoryMiB)} / ${formatNumber(pod.memoryLimitMiB)} MiB`, level: levelOf(container.memoryMiB / pod.memoryLimitMiB) } }] : []),
      probe('readinessProbe', readiness),
      probe('livenessProbe', liveness),
      { label: '版本', value: `r${pod.revision}${revision === 'new' ? '，新版' : revision === 'old' ? '，舊版' : ''}` },
      { label: '重啟', value: `${formatNumber(pod.restarts)} 次`, tone: pod.restarts > 0 ? 'bad' : 'plain' },
      ...(pod.lastReason && !shortage ? [{ label: '上次結束', value: reasonText(pod.lastReason) ?? pod.lastReason }] : []),
    ];
  },
  knobs: [
    { title: '端點與 process', keys: ['endpoint.kind', 'server.threadpool', 'server.layer', 'server.workers', 'server.cpuLimit', 'memory.limitMiB', 'k8s.cpuRequest'] },
    { title: '連線池', keys: ['pool.size', 'pool.maxOverflow', 'pool.timeoutMs', 'pool.engines', 'pool.prewarm'] },
    { title: 'readinessProbe', keys: ['readiness.enabled', 'readiness.periodSec', 'readiness.timeoutSec', 'readiness.failureThreshold'] },
    { title: 'livenessProbe', keys: ['liveness.enabled', 'liveness.periodSec', 'liveness.timeoutSec', 'liveness.failureThreshold'] },
    { title: '關閉的時候', keys: ['k8s.preStopSec', 'k8s.graceSec'] },
  ],
  actions(view, node) {
    const { session, state } = view;
    const podId = node.id;
    const kill = mayTrigger(state, 'kill-pod');
    return [
      mayTrigger(state, 'crash-pod') && { id: 'crash-pod', label: '讓容器當掉', hint: '程式自己結束，kubelet 在同一個 Pod 裡重啟它', run: () => session.trigger({ type: 'crash', podId }) },
      kill && { id: 'delete-pod', label: '刪除 Pod', hint: 'kubectl delete pod：先走 preStop 和 SIGTERM，Deployment 會補一個新的', run: () => session.trigger({ type: 'deletePod', podId }) },
      kill && { id: 'kill-pod', label: '強制刪除', hint: 'kubectl delete pod --force --grace-period=0：手上的請求全部斷掉', run: () => session.trigger({ type: 'kill', podId }) },
    ].filter(Boolean);
  },
  mirror: 'yaml',
});
