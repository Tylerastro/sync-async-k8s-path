/** PostgreSQL: its connections and the transactions running on them. */
import { formatCompact, formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { lately } from './lately.js';
import { idlePoolOf, poolOf } from './process-model.js';
import { levelOf, percent } from '../canvas/gauge.js';

/** Refusing now, not once upon a time. */
const refusing = (view) => lately(view, 'refused', view.topo.database.refused);
const fullness = ({ topo: { database } }) => database.connections / database.maxConnections;

/** Who has the connections open: every pool of every process, used by the endpoint or not, unless PgBouncer is in between. */
function holders(view) {
  const behind = new Set((view.topo.pods ?? []).filter((pod) => pod.viaPgbouncer).map((pod) => pod.name));
  const running = view.topo.containers.filter((c) => c.state === 'running' && !behind.has(c.id)).flatMap((c) => c.processes);
  const open = (pick) => running.reduce((sum, process) => sum + (pick(view, process)?.open ?? 0), 0);
  return { used: open(poolOf), idle: open(idlePoolOf) };
}

registerNodeKind({
  id: 'database',
  order: 80,
  instances: (view) => (view.usesDatabase ? [{ id: 'db' }] : []),
  chip(view) {
    const { connections, maxConnections } = view.topo.database;
    const no = refusing(view);
    const full = fullness(view) >= 0.95;
    // Whoever does not get all it asks for gives everything back: a moment later the places are free again.
    const figure = `${formatNumber(connections)} / ${formatNumber(maxConnections)}`;
    if (no && !full) return { title: 'PostgreSQL', figure: `${figure} 條`, status: 'bad', note: `too many clients already：有人要的連線比剩下的多，沒拿滿就全部放掉了` };
    return {
      title: 'PostgreSQL',
      figure: `${figure} 條`,
      spare: view.topology !== 'k8s', // on a full card the block says it
      status: no ? 'bad' : full ? 'warn' : 'ok',
      note: no ? `too many clients already：${formatNumber(maxConnections)} 條都開著` : full ? '連線快用完了' : '收得下',
    };
  },
  about: '資料庫。能開的連線總數是 `max_connections`。連線池開著的連線不管有沒有在用，都佔一條；滿了之後，新的連線會被拒絕。「交易進行中」是其中真的在跑查詢的。',
  busy: (view) => view.topo.database.active > 0,
  figures(view) {
    const { connections, maxConnections, active, refused } = view.topo.database;
    const { used, idle } = holders(view);
    const pooled = view.topo.pgbouncer?.servers ?? 0;
    return [
      { label: '開著的連線', value: `${formatNumber(connections)} / ${formatNumber(maxConnections)}`, share: fullness(view), tone: fullness(view) >= 0.95 ? 'bad' : 'db', brief: { label: '連線' }, gauge: { value: percent(fullness(view)), more: `${formatNumber(connections)} / ${formatNumber(maxConnections)} 條${refusing(view) ? '，拒絕新的' : ''}`, level: levelOf(fullness(view), { stuck: refusing(view), queues: true }) } },
      { label: '交易進行中', value: formatNumber(active), share: active / maxConnections, tone: 'db', brief: { label: '進行中' }, gauge: { value: formatNumber(active), more: '', level: active > 0 ? 'ok' : 'off' } },
      ...(pooled > 0 ? [{ label: 'PgBouncer 的連線', value: formatNumber(pooled), tone: 'db', brief: { label: 'PgBouncer' }, minor: true }] : []),
      ...(idle > 0 ? [{ label: '端點在用的池', value: formatNumber(used), brief: { label: '在用的池' } }, { label: '另一個 engine 的池', value: `${formatNumber(idle)}，閒著`, tone: 'off', brief: { label: '閒著的池', value: formatNumber(idle) } }] : []),
      { label: 'CPU', value: `${formatCompact(view.bucket?.dbCpuPct ?? 0)}%` },
      ...(refused > 0 ? [{ label: '拒絕過的連線', value: formatNumber(refused), tone: 'bad', brief: { label: '拒絕過' } }] : []),
    ];
  },
  knobs: ['db.maxConnections', 'db.reserved'],
  mirror: 'yaml',
});
