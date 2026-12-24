/**
 * The HorizontalPodAutoscaler: a dial from 0 to twice the target. The needle is the average CPU of the Pods, the green zone
 * at the top is where it leaves everything as it is. The ring on the ground is the clock: it only looks when that is full.
 */
import { mayChange } from '../canvas/offers.js';
import { formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { HPA_REASON, scalingNow } from './k8s-state.js';

const wants = ({ current, desired }) => desired !== null && desired !== current;

registerNodeKind({
  id: 'hpa',
  order: 41,
  lane: 'below',
  beside: 'pod',
  instances: (view) => (view.topo.hpa?.enabled ? [{ id: 'hpa' }] : []),
  chip(view) {
    const { hpa } = view.topo;
    const { current, utilizationPct, targetCpuPct, reason, max } = hpa;
    const last = scalingNow(view);
    if (last) return { title: 'HPA', figure: `${formatNumber(last.from)} → ${formatNumber(last.to)} 個 Pod`, status: 'busy', note: last.to > last.from ? '剛剛加了 Pod' : '剛剛減了 Pod' };
    const full = reason === 'above_target' && current >= max;
    return {
      title: 'HPA',
      figure: utilizationPct === null ? '等 CPU 數據' : `CPU ${formatNumber(utilizationPct)} / ${formatNumber(targetCpuPct)}%`,
      spare: true,
      status: full ? 'bad' : wants(hpa) ? 'busy' : utilizationPct !== null && utilizationPct > hpa.scaleUpAbovePct ? 'warn' : 'ok',
      note: utilizationPct === null ? '還沒有 CPU 數據' : `平均 CPU ${formatNumber(utilizationPct)}%，目標 ${formatNumber(targetCpuPct)}%。${full ? `已經到 maxReplicas ${formatNumber(max)}` : HPA_REASON[reason] ?? '還沒算過'}`,
    };
  },
  switch: 'hpa.enabled',
  remove: (view) => (mayChange(view.state, 'hpa.enabled') ? { label: '關掉 HPA，Pod 數由 replicas 決定', run: () => view.session.set('hpa.enabled', false) } : null),
  about: '每隔一段時間看一次 Pod 的平均 CPU：高於目標就加 Pod，低於目標就減。它只看 CPU，看不到有多少人在排隊。開著的時候，`replicas` 只是起始值。',
  figures(view) {
    const { hpa, pods } = view.topo;
    const { min, max, current, desired, utilizationPct, targetCpuPct, reason, lastSyncAt } = hpa;
    const last = scalingNow(view);
    const next = lastSyncAt === null ? null : Math.max(0, view.config.hpa.syncSec - (view.snapshot.t - lastSyncAt) / 1000);
    return [
      { label: '平均 CPU', value: utilizationPct === null ? '還沒有數據' : `${formatNumber(utilizationPct)}%，目標 ${formatNumber(targetCpuPct)}%`, share: (utilizationPct ?? 0) / (2 * targetCpuPct), tone: utilizationPct > hpa.scaleUpAbovePct ? 'bad' : 'ok', brief: { label: 'CPU', value: utilizationPct === null ? '沒數據' : `${formatNumber(utilizationPct)}%` }, gauge: { value: utilizationPct === null ? '—' : `${formatNumber(utilizationPct)}%`, more: `目標 ${formatNumber(targetCpuPct)}%`, level: utilizationPct === null ? 'off' : utilizationPct > hpa.scaleUpAbovePct ? 'warn' : 'ok' } },
      { label: 'Pod 數', value: last ? `${formatNumber(last.from)} 改成 ${formatNumber(last.to)}` : wants(hpa) ? `${formatNumber(current)}，想要 ${formatNumber(desired)}` : formatNumber(current), tone: last || wants(hpa) ? 'busy' : 'plain', brief: { label: 'Pod', value: last ? `${formatNumber(last.from)} → ${formatNumber(last.to)}` : wants(hpa) ? `${formatNumber(current)} → ${formatNumber(desired)}` : formatNumber(current) }, gauge: { value: last ? `${formatNumber(last.from)} → ${formatNumber(last.to)}` : wants(hpa) ? `${formatNumber(current)} → ${formatNumber(desired)}` : formatNumber(current), more: `${formatNumber(min)} 到 ${formatNumber(max)} 個`, level: last || wants(hpa) ? 'warn' : 'ok' } },
      { label: '上次的決定', value: HPA_REASON[reason] ?? '還沒算過', brief: { label: '' }, minor: true },
      { label: '下次計算', value: next === null ? '還沒開始' : `${formatNumber(next)} 秒後`, brief: { label: '下次', value: next === null ? '還沒' : `${formatNumber(next)} 秒` } },
      { label: '範圍', value: `${formatNumber(min)} 到 ${formatNumber(max)} 個`, brief: { value: min === max ? formatNumber(min) : `${formatNumber(min)}–${formatNumber(max)}` } },
      ...pods.filter((pod) => pod.hpaCpuPct !== null).map((pod) => ({ label: pod.name, value: `${formatNumber(pod.hpaCpuPct)}%`, share: pod.hpaCpuPct / (2 * targetCpuPct), tone: pod.hpaCpuPct > hpa.scaleUpAbovePct ? 'bad' : 'plain', brief: { label: pod.name.replace(/^app-/, '') } })),
    ];
  },
  knobs: ['hpa.min', 'hpa.max', 'hpa.targetCpuPct', 'hpa.tolerancePct', 'hpa.syncSec', 'hpa.scaleUpWindowSec', 'hpa.scaleDownWindowSec', 'k8s.replicas', 'k8s.cpuRequest'],
  mirror: 'yaml',
});
