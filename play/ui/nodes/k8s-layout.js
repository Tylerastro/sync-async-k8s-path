/** What the cards and lines of the cluster share: the places of Pods, and the ways between cards. DOM-free. */

/** A lone Pod with one worker has room for everything on its card, as long as no second Pod has come. */
export const podDetail = (view) => (crowd(view).single ? 'full' : 'compact');

/** Has the scheduler found room for it? */
const placed = (pod) => pod.status !== 'Pending';

/** Map pod name -> its place among the Pods, kept for as long as it lives. */
export const podPlaces = (view) => view.slots('pods').take(view.topo.pods.filter(placed).map((pod) => pod.name));

/**
 * What this run has seen so far: the places of Pods do not get fewer while a rollout or the HPA makes their number go up
 * and down.
 */
function crowd(view) {
  const { pods, deployment, hpa, containers } = view.topo;
  const seen = view.memo('crowd', () => ({ many: false, most: 0 }));
  seen.many ||= pods.length > 1 || deployment.replicas > 1 || hpa.enabled;
  const { nodeCores, cpuRequest } = view.config.k8s;
  seen.most = Math.max(seen.most, pods.filter(placed).length, Math.min(deployment.replicas, Math.floor(nodeCores / cpuRequest + 1e-9)));
  return {
    single: !seen.many && view.config.server.workers === 1,
    workers: Math.max(view.config.server.workers, ...containers.map((c) => c.processes.length)),
    most: seen.most,
  };
}

// --- the whole picture

const CORNER = 1; // from the corner of a node to where a track leaves it towards the front

/** Pods stand in two rows in a wide window, in up to four columns in a tall one. */
export const cardColumns = (count, flow) => (flow === 'x' ? Math.max(1, Math.ceil(count / 2)) : count > 4 ? 4 : Math.min(2, count));

/** Places for Pods in this run. There are never fewer than there were, so that a rollout moves nobody. */
export const seatsOf = (view) => crowd(view).most;

// --- tracks

/** Corners without repeats and without the ones in the middle of a straight piece. */
export function tidy(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.hypot(last.x - p.x, last.y - p.y) < 0.01) continue;
    const before = out[out.length - 2];
    if (before && ((Math.abs(before.x - last.x) < 0.01 && Math.abs(last.x - p.x) < 0.01) || (Math.abs(before.y - last.y) < 0.01 && Math.abs(last.y - p.y) < 0.01))) out.pop();
    out.push(p);
  }
  return out;
}

/** Out at the front, where one node stands below the other. Otherwise null: the usual way, from side to side. */
export function downTrack(from, to) {
  const left = Math.max(from.x, to.x);
  const width = Math.min(from.x + from.w, to.x + to.w) - left;
  if (to.y < from.y + from.d) return null;
  const port = to.y + (to.port ?? to.d / 2);
  if (width < 0.7 * Math.min(from.w, to.w)) return to.x > from.x + CORNER + 0.3 && to.x < from.x + from.w ? [{ x: from.x + CORNER, y: from.y + from.d }, { x: from.x + CORNER, y: port }, { x: to.x, y: port }] : null;
  return [{ x: left + width / 2, y: from.y + from.d }, { x: left + width / 2, y: to.y }];
}
