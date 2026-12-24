/**
 * The Deployment: a foreman with a work plan. One plate per Pod: raised and green when it is Ready, slate for the old
 * revision, a flat outline for one that is still missing. During a rollout a bar along the front shows how far it is.
 */
import { mayTrigger, nextAction } from '../canvas/offers.js';
import { formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { rolloutText } from './k8s-state.js';

const rollout = (view) => rolloutText(view.topo.deployment, view.snapshot.t);

registerNodeKind({
  id: 'deployment',
  order: 42,
  lane: 'below',
  beside: 'pod',
  instances: (view) => (view.topology === 'k8s' && view.topo.deployment ? [{ id: 'deployment' }] : []),
  chip(view) {
    const { deployment } = view.topo;
    const { replicas, ready } = deployment;
    const now = rollout(view);
    if (nextAction(view.state) === 'rollout') return { title: 'Deployment', figure: '按這裡換版', status: 'busy', note: '選它，再按「換版」' };
    if (now) return { title: 'Deployment', figure: now.text, status: now.tone, note: now.long };
    return {
      title: 'Deployment',
      figure: `${formatNumber(ready)} / ${formatNumber(replicas)} Ready`,
      spare: true,
      status: ready >= replicas ? 'ok' : ready === 0 ? 'bad' : 'warn',
      note: ready >= replicas ? '想要的 Pod 都在' : `還差 ${formatNumber(replicas - ready)} 個 Ready 的 Pod`,
    };
  },
  about: 'Deployment 讓 Pod 的數量和版本保持在它想要的樣子。換版的進度寫在它的名字旁邊。HPA 開著的時候，`replicas` 只是起始值，之後由 HPA 決定。',
  figures(view) {
    const { deployment, hpa } = view.topo;
    const { rollout: r, updated, updatedReady, old, replicas, ready, strategy, maxSurge, maxUnavailable } = deployment;
    const now = rollout(view);
    return [
      { label: 'Ready 的 Pod', value: `${formatNumber(ready)} / ${formatNumber(replicas)}`, share: replicas > 0 ? ready / replicas : 0, tone: ready >= replicas ? 'ok' : 'bad', brief: { label: 'Ready' }, gauge: { value: `${formatNumber(ready)} / ${formatNumber(replicas)}`, more: now?.text ?? '', level: ready >= replicas ? 'ok' : ready === 0 ? 'full' : 'warn' } },
      ...(hpa.enabled ? [{ label: 'replicas', value: '起始值，由 HPA 決定', tone: 'async', brief: { value: '由 HPA 決定' }, minor: true }] : []),
      ...(now ? [{ label: '換版', value: now.long, tone: now.tone, brief: { label: '', value: now.text } }] : []),
      ...(old > 0 || r.status === 'progressing' ? [{ label: '新版 Pod', value: `${formatNumber(updated)} 個，${formatNumber(updatedReady)} 個 Ready`, brief: { label: '新版', value: `${formatNumber(updatedReady)} / ${formatNumber(updated)}` } }, { label: '舊版 Pod', value: `${formatNumber(old)} 個`, brief: { label: '舊版' } }] : []),
      { label: '策略', value: strategy === 'Recreate' ? 'Recreate' : `RollingUpdate +${formatNumber(maxSurge)} −${formatNumber(maxUnavailable)}`, brief: { value: strategy === 'Recreate' ? 'Recreate' : `+${formatNumber(maxSurge)} −${formatNumber(maxUnavailable)}` } },
    ];
  },
  knobs: [
    { title: 'Pod 數', keys: ['k8s.replicas'] },
    { title: '換版', keys: ['k8s.strategy', 'k8s.maxSurge', 'k8s.maxUnavailable', 'k8s.progressDeadlineSec', 'k8s.preStopSec', 'k8s.graceSec'] },
  ],
  actions(view) {
    const { session, state } = view;
    return [
      mayTrigger(state, 'rollout') && { id: 'rollout', label: '換版', hint: '改 Pod template，觸發一次 rollout', run: () => session.trigger({ type: 'rollout' }) },
      mayTrigger(state, 'rollback') && { id: 'rollback', label: '回滾', hint: 'kubectl rollout undo：換回上一版', disabled: !view.topo.deployment.canRollback, run: () => session.trigger({ type: 'rollback' }) },
    ].filter(Boolean);
  },
  mirror: 'yaml',
});
