/**
 * The Service: a turntable with a signpost. One board on the post for every Pod it sends new connections to right now. In
 * front of it is the bench of those who get no answer: their Pod is gone, or there is nobody to send them to.
 */
import { formatNumber } from '../format.js';
import { strandedRequests } from '../narrate-k8s.js';
import { registerNodeKind } from '../registry.js';
import { failureTotals } from './k8s-state.js';

/** Requests without an answer for longer than a connection normally takes. */
const waiting = (view) => strandedRequests(view.snapshot).filter((req) => !req.probe);
const stuck = (view) => waiting(view).filter((req) => req.stageAgeMs > 1000).length * view.snapshot.sampleRate;
/** kube-proxy learns about a Pod's end a moment late: until then new connections go to somebody who is not there. */
const ghosts = (view) => view.topo.service.endpoints.filter((name) => !view.topo.pods.some((pod) => pod.name === name));
/** During and after a rollout everybody wants to know whether it cost anything, also when the answer is 0. */
const rolling = (view) => view.topo.deployment.rollout.startedAt !== null;
const short = (name) => name.replace(/^app-/, '');
const failing = (view) => (view.bucket?.failRps ?? 0) > 0;

registerNodeKind({
  id: 'service',
  order: 20,
  instances: (view) => (view.topology === 'k8s' ? [{ id: 'service' }] : []),
  chip(view) {
    const { endpoints } = view.topo.service;
    const lost = ghosts(view).length;
    const hanging = stuck(view);
    const none = endpoints.length === 0;
    const failed = failureTotals(view).reduce((sum, { count }) => sum + count, 0);
    return {
      title: 'Service',
      // One thing at a time, the worst first. A rollout is about whether anybody notices, so 0 is worth saying, too.
      figure: hanging > 0 ? `等不到回應 ${formatNumber(hanging)}` : none ? '沒有後端' : failed > 0 || rolling(view) ? `失敗 ${formatNumber(failed)}` : `${formatNumber(endpoints.length)} 個後端`,
      spare: !(hanging > 0 || none || failed > 0 || rolling(view)),
      status: none || hanging > 0 || failing(view) ? 'bad' : lost > 0 ? 'warn' : 'ok',
      note: none ? '沒有 Ready 的 Pod，新連線不是被拒絕，就是等到逾時' : hanging > 0 ? '連到已經消失的 Pod，要等用戶端逾時才會放手' : lost > 0 ? `規則還指著 ${lost} 個已經消失的 Pod` : '新連線隨機分給其中一個 Pod',
    };
  },
  about: '固定的入口。它分的是**連線**，不是請求：建立連線的時候選一個 Ready 的 Pod，之後這條 keep-alive 連線上的每個請求都走同一個 Pod。「現在的後端」是它現在會選的 Pod。',
  figures(view) {
    const { service, pods } = view.topo;
    const lost = stuck(view);
    const gone = ghosts(view);
    const total = Math.max(1, pods.reduce((sum, pod) => sum + pod.connections, 0));
    const failures = failureTotals(view);
    return [
      { label: '現在的後端', value: `${formatNumber(service.endpoints.length)} / ${formatNumber(pods.length)} 個 Pod`, tone: service.endpoints.length === 0 ? 'bad' : 'ok', brief: { label: '後端', value: `${formatNumber(service.endpoints.length)} / ${formatNumber(pods.length)}` }, gauge: { value: `${formatNumber(service.endpoints.length)} / ${formatNumber(pods.length)}`, more: failing(view) ? '有請求失敗' : '', level: service.endpoints.length === 0 || failing(view) ? 'full' : service.endpoints.length < pods.length ? 'warn' : 'ok' } },
      ...(lost > 0 ? [{ label: '等不到回應', value: formatNumber(lost), tone: 'bad', brief: { label: '等不到' } }] : []),
      ...(failures.length > 0 ? [{ label: '失敗（累計）', value: failures.map(({ name, count }) => `${name} ${formatNumber(count)}`).join('，'), tone: failing(view) ? 'bad' : 'plain', brief: { label: '失敗', value: formatNumber(failures.reduce((sum, { count }) => sum + count, 0)) } }] : []),
      ...gone.map((name) => ({ label: name, value: '已經消失，規則還沒更新', tone: 'bad', brief: { label: short(name), value: '消失了' } })),
      ...pods.map((pod) => ({ label: pod.name, value: `${formatNumber(pod.connections)} 條${service.endpoints.includes(pod.name) ? '' : '，不收新的'}`, share: pod.connections / total, tone: service.endpoints.includes(pod.name) ? 'ok' : 'off', brief: { label: short(pod.name), value: `${formatNumber(pod.connections)} 條` } })),
    ];
  },
  knobs: [],
  mirror: 'yaml',
});
