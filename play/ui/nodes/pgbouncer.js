/**
 * PgBouncer: a counter between the app and PostgreSQL. The tank holds the connections the Pods opened to it, against
 * MAX_CLIENT_CONN; the rack holds the few it keeps open to the database. A transaction borrows one of those and waits on
 * the mat when all of them are out.
 */
import { mayChange } from '../canvas/offers.js';
import { formatMs, formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { lately } from './lately.js';
import { levelOf, percent } from '../canvas/gauge.js';

const refusing = (view) => lately(view, 'pgbouncer refused', view.topo.pgbouncer.refused);
/** Taken out, but Pods of the old revision are still connected to it. */
const leaving = ({ topo: { pgbouncer } }) => !pgbouncer.enabled;
/** A transaction or two always wait for a moment; a crowd is what matters. */
const crowded = ({ topo: { pgbouncer } }) => pgbouncer.waiting >= 5;

registerNodeKind({
  id: 'pgbouncer',
  order: 60,
  instances: ({ topo: { pgbouncer } }) => (pgbouncer && (pgbouncer.enabled || pgbouncer.clients > 0) ? [{ id: 'pgbouncer' }] : []),
  chip(view) {
    const { waiting, active, maxServers, clients, maxClientConn } = view.topo.pgbouncer;
    if (leaving(view)) return { title: 'PgBouncer', figure: `退場中，剩 ${formatNumber(clients)} 條`, status: 'off', note: '舊 Pod 還接著它，換版換完才會消失' };
    if (refusing(view)) return { title: 'PgBouncer', figure: '拒絕新連線', status: 'bad', note: `Pod 接進來的連線到 MAX_CLIENT_CONN 了（${formatNumber(maxClientConn)}）` };
    return {
      title: 'PgBouncer',
      figure: crowded(view) ? `排隊 ${formatNumber(waiting)}` : `${formatNumber(active)} / ${formatNumber(maxServers)} 在忙`,
      spare: true,
      status: crowded(view) ? 'warn' : 'ok',
      note: crowded(view) ? `${formatNumber(maxServers)} 條 server 連線都借出去了` : `${formatNumber(clients)} 條進來，只用 ${formatNumber(maxServers)} 條連到資料庫`,
    };
  },
  switch: 'pgbouncer.enabled',
  remove: (view) => (mayChange(view.state, 'pgbouncer.enabled') && !leaving(view) ? { label: '拿掉 PgBouncer，app 直連 PostgreSQL', run: () => view.session.set('pgbouncer.enabled', false) } : null),
  about: '擋在 PostgreSQL 前面的連線池（transaction pooling）。Pod 的連線都接到它，做交易的時候才借一條真正的資料庫連線，做完馬上還。所以 Pod 再多，PostgreSQL 看到的還是 `DEFAULT_POOL_SIZE` 條。',
  busy: (view) => view.topo.pgbouncer.active + view.topo.pgbouncer.waiting > 0,
  figures(view) {
    const { clients, maxClientConn, active, servers, maxServers, waiting, maxWaitMs, refused } = view.topo.pgbouncer;
    return [
      { label: 'Pod 接進來的連線', value: `${formatNumber(clients)} / ${formatNumber(maxClientConn)}`, share: clients / maxClientConn, tone: clients >= maxClientConn ? 'bad' : 'plain', brief: { label: '接進來' }, gauge: { value: percent(clients / maxClientConn), more: `${formatNumber(clients)} / ${formatNumber(maxClientConn)}`, level: levelOf(clients / maxClientConn, { stuck: clients >= maxClientConn, queues: true }) } },
      { label: '到資料庫的連線', value: `${formatNumber(servers)} / ${formatNumber(maxServers)}`, share: servers / maxServers, tone: 'db', brief: { label: '到資料庫' }, minor: true },
      { label: '交易進行中', value: formatNumber(active), share: active / maxServers, tone: active >= maxServers ? 'warn' : 'db', brief: { label: '進行中' }, gauge: { value: percent(active / maxServers), more: `${formatNumber(active)} / ${formatNumber(maxServers)}${waiting > 0 ? `，排隊 ${formatNumber(waiting)}` : ''}`, level: levelOf(active / maxServers, { waiting, queues: true }) } },
      { label: '排隊的交易', value: waiting > 0 ? `${formatNumber(waiting)}，最久 ${formatMs(maxWaitMs)}` : '0', tone: waiting > 0 ? 'warn' : 'ok', brief: { label: '排隊', value: formatNumber(waiting) } },
      ...(refused > 0 ? [{ label: '拒絕過的連線', value: formatNumber(refused), tone: 'bad', brief: { label: '拒絕過' } }] : []),
    ];
  },
  knobs: ['pgbouncer.defaultPoolSize', 'pgbouncer.maxClientConn', 'db.reserved'],
  mirror: 'yaml',
});
