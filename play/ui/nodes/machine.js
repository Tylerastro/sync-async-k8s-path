/**
 * The machine the Pods run on (a Kubernetes node), as the plate they stand on. Its cores lie along the front: one for every
 * core, taken by what the Pods ask for in `requests.cpu` and filled by what they really use.
 */
import { formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { clusterCards } from './k8s-cards.js';
import { levelOf, percent } from '../canvas/gauge.js';

const NAME = '機器';

const used = (view) => (view.bucket?.processes ?? []).reduce((sum, p) => sum + p.cpuPct, 0) / 100;
const waiting = (view) => view.topo.pods.filter((pod) => pod.status === 'Pending').length;
const cores = (value) => formatNumber(value, Number.isInteger(value) ? 0 : 1);

registerNodeKind({
  id: 'machine',
  order: 39,
  lane: 'below',
  beside: 'pod',
  cards: clusterCards,
  instances: (view) => (view.topology === 'k8s' ? [{ id: 'machine', detail: 'compact' }] : []),
  chip(view) {
    const { cores: total, requested } = view.topo.node;
    const left = waiting(view);
    return {
      title: NAME,
      figure: `${cores(requested)} / ${cores(total)} 核`,
      spare: true,
      status: left > 0 || requested > total ? 'bad' : 'ok',
      note: left > 0 ? `${formatNumber(left)} 個 Pod 放不下` : `requests.cpu 佔掉的核心，真正用掉 ${formatNumber(used(view), 1)} 核`,
    };
  },
  about: 'Pod 都跑在這一台機器上。排程器看 `requests.cpu` 決定放不放得下：「requests 佔掉」是已經訂走的核心，「真正用掉」是現在實際在用的。放不下的 Pod 會停在 Pending。',
  figures(view) {
    const { cores: total, requested } = view.topo.node;
    const left = waiting(view);
    return [
      { label: 'requests 佔掉', value: `${cores(requested)} / ${cores(total)} 核`, share: requested / total, tone: left > 0 ? 'bad' : 'plain', brief: { label: '佔掉', value: `${cores(requested)} / ${cores(total)}` }, gauge: { value: percent(requested / total), more: `${cores(requested)} / ${cores(total)} 核${left > 0 ? '，放不下' : ''}`, level: levelOf(requested / total, { stuck: left > 0, queues: true }) } },
      { label: '真正用掉', value: `${formatNumber(used(view), 1)} 核`, share: used(view) / total, tone: 'warn', brief: { label: '用掉' }, gauge: { value: percent(used(view) / total), more: `${formatNumber(used(view), 1)} / ${cores(total)} 核`, level: levelOf(used(view) / total) } },
      { label: 'Pod', value: `${formatNumber(view.topo.pods.length)} 個` },
      ...(left > 0 ? [{ label: '放不下（Pending）', value: `${formatNumber(left)} 個`, tone: 'bad', brief: { label: '放不下' } }] : []),
    ];
  },
  knobs: ['k8s.nodeCores', 'k8s.cpuRequest'],
  mirror: 'yaml',
});
