/**
 * Lines of the cluster: Locust to the Service, the Service to every Pod it sends to or that still holds connections, and from
 * there to PgBouncer or PostgreSQL, whichever this Pod is connected to: during a rollout there may be both. A dashed branch
 * gets no new connections, but the old ones still run on it.
 */
import { registerLinks } from '../registry.js';
import './deployment.js';
import { cardTrack, podCardTracks } from './k8s-cards.js';

registerLinks({
  id: 'k8s',
  links(view, nodes) {
    if (view.topology !== 'k8s') return [];
    const { service, pods } = view.topo;
    const endpoints = new Set(service.endpoints);
    const entry = nodes.get('service');
    const between = (from, to) => ({ from, to, points: nodes.has(from) && nodes.has(to) ? cardTrack(nodes.get(from), nodes.get(to)) : null });
    const cards = pods.map((pod) => nodes.get(pod.name)).filter(Boolean);
    const links = [between('locust', 'service')];
    for (const pod of pods) {
      const node = nodes.get(pod.name);
      if (!node) continue;
      const storeId = pod.viaPgbouncer && nodes.has('pgbouncer') ? 'pgbouncer' : 'db';
      const store = nodes.get(storeId);
      const open = endpoints.has(pod.name);
      const ways = entry && store ? podCardTracks({ service: entry, pod: node, store, pods: cards }) : null;
      const enters = open || pod.connections > 0;
      const leaves = pod.phase === 'Running' && pod.status === 'Running';
      if (enters) links.push({ from: 'service', to: pod.name, dashed: !open, points: ways?.into });
      if (leaves || (pod.terminating && pod.connections > 0)) links.push({ from: pod.name, to: storeId, points: ways?.out });
    }
    if (nodes.has('pgbouncer')) links.push(between('pgbouncer', 'db'));
    return links;
  },
});
