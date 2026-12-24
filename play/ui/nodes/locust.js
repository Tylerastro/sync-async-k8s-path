/** Locust: the users that send the load, and the machine that has to send it. */
import { mayChange } from '../canvas/offers.js';
import { formatMs, formatNumber } from '../format.js';
import { registerNodeKind } from '../registry.js';
import { levelOf, percent } from '../canvas/gauge.js';

/** What a client sees when a request fails, in the order of how common it is in the labs. */
const FAILURES = {
  http_500_pool_timeout: 'HTTP 500，等不到連線',
  http_500_db_refused: 'HTTP 500，資料庫拒絕',
  timeout: '等太久，user 放棄',
  connection_reset: '連線被切斷',
  connection_refused: '連不上，被拒絕',
  dns_error: '找不到這個服務',
};

const cpuOf = (view) => view.bucket?.attackerCpuPct ?? 0;
const shareOf = (view) => cpuOf(view) / (100 * view.topo.attacker.processes);
const isFull = (view) => shareOf(view) >= 0.95;

/** Users per second that come (positive) or go, from the last two seconds. A run that is over has no trend. */
export function trendOf({ state, bucket, before }) {
  if (!bucket || !before || state.phase === 'done') return 0;
  const rate = (bucket.users - before.users) / (bucket.t - before.t);
  return Math.abs(rate) < 0.5 ? 0 : rate;
}

const signed = (rate) => `${rate > 0 ? '＋' : '−'}${formatNumber(Math.max(1, Math.abs(rate)))}`;
/** Failures of the last second by type, the most frequent first: [[type, count]]. */
const failuresOf = (view) => Object.entries(view.bucket?.failures ?? {}).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
const failRate = (view) => (view.snapshot.t > 0 ? view.bucket?.failRps ?? 0 : 0);

/** How many users a dropped figure adds: enough to matter, small enough to repeat. */
export const userStep = (users) => (users < 50 ? 10 : users < 500 ? 50 : 500);

export function addUsers(session) {
  const { users, mode } = session.state.config.load;
  if (mode === 'curve') {
    session.notify('現在人數由負載曲線決定。要直接加人，先把流量模式換成「固定人數」。', 'ask');
    return false;
  }
  return session.set('load.users', Math.min(5000, users + userStep(users)));
}

registerNodeKind({
  id: 'locust',
  order: 0,
  instances: () => [{ id: 'locust' }],
  chip(view) {
    const { users } = view.topo.attacker;
    const { load } = view.config;
    const started = view.snapshot.t > 0;
    const rate = started ? trendOf(view) : 0;
    const failing = failRate(view) >= 1;
    const wanted = load.mode === 'curve' ? '照負載曲線' : `${formatNumber(load.users)} users`;
    return {
      title: 'Locust',
      figure: !started || (users === 0 && rate === 0) ? wanted : `${formatNumber(users)} users${rate > 0 ? ' ↗' : rate < 0 ? ' ↘' : ''}`,
      status: isFull(view) || failing ? 'bad' : started ? 'ok' : 'off',
      note: isFull(view) ? '自己的 CPU 滿了，量到的是壓測工具' : failing ? `每秒有 ${formatNumber(failRate(view))} 個請求失敗` : !started ? '還沒開始送' : rate !== 0 ? `人數每秒 ${signed(rate)}` : '送流量中',
    };
  },
  drops: [{
    id: 'users',
    accepts: (payload, view) => payload.kind === 'users' && view.config.load.mode !== 'curve' && view.config.load.users < 5000,
    preview: (payload, view) => {
      const { users } = view.config.load;
      return `users ${formatNumber(users)} 改成 ${formatNumber(Math.min(5000, users + userStep(users)))}`;
    },
    drop: (payload, view) => addUsers(view.session),
  }],
  about: '壓測工具。每個 user 送出一個請求，等到回應，隔一段等待間隔（`wait_time`）再送下一個。「等回應」是現在有請求在路上的 user。它自己的 CPU 滿了，就量不到靶機的極限。',
  busy: (view) => view.topo.attacker.users > 0,
  figures(view) {
    const { users, waiting, thinking, abandoned, processes } = view.topo.attacker;
    const full = isFull(view);
    const rate = view.snapshot.t > 0 ? trendOf(view) : 0;
    const percent = (n) => (users > 0 ? n / users : 0);
    const { load } = view.config;
    const own = { label: '自己的 CPU', value: `${formatNumber(cpuOf(view))}%，上限 ${processes * 100}%`, share: shareOf(view), tone: full ? 'bad' : 'plain', brief: { label: 'CPU', value: `${formatNumber(cpuOf(view))}%` }, gauge: { value: `${formatNumber(cpuOf(view))}%`, more: `上限 ${processes * 100}%`, level: levelOf(shareOf(view), { stuck: full }) } };
    // Before the start nobody is there yet; a bare 0 would look like the setting.
    if (view.snapshot.t === 0 && users === 0) return [
      { label: '等回應', value: '0', tone: 'off', brief: { label: '在等' }, gauge: { value: '0', more: '', level: 'off' } }, // the same blocks in the same order as during a run
      own,
      { label: '開始後的 users', value: load.mode === 'curve' ? '照負載曲線' : formatNumber(load.users), brief: { label: 'users', value: load.mode === 'curve' ? '照曲線' : formatNumber(load.users) } },
      { label: '送出的速度', value: load.waitMax > 0 ? `收到回應後隔 ${formatNumber(load.waitMin, load.waitMin % 1 ? 1 : 0)}–${formatNumber(load.waitMax, load.waitMax % 1 ? 1 : 0)} 秒再送` : '收到回應就再送', tone: 'off', brief: { label: '', value: load.waitMax > 0 ? '隔一下再送' : '收到就再送' } },
    ];
    return [
      { label: 'users', value: `${formatNumber(users)}${rate !== 0 ? `，每秒 ${signed(rate)}` : ''}`, tone: rate > 0 ? 'warn' : 'plain', brief: { value: formatNumber(users) } },
      { label: '等回應', value: formatNumber(waiting), share: percent(waiting), tone: 'queue', brief: { label: '在等' }, gauge: { value: formatNumber(waiting), more: load.waitMax > 0 ? `間隔中 ${formatNumber(thinking)}` : '', level: waiting > 0 ? 'ok' : 'off' } },
      { label: '間隔中', value: formatNumber(thinking), share: percent(thinking), tone: 'off', minor: load.waitMax === 0 },
      ...(abandoned > 0 ? [{ label: '已離開，請求還在處理', value: formatNumber(abandoned), tone: 'warn', brief: { label: '已離開' } }] : []),
      own,
      ...(view.bucket && view.snapshot.t > 0 ? [{ label: 'p50 / p95', value: `${formatMs(view.bucket.p50WindowMs)} / ${formatMs(view.bucket.p95WindowMs)}`, brief: { label: 'p95', value: formatMs(view.bucket.p95WindowMs) } }] : []),
      ...failuresOf(view).map(([type, count]) => ({ label: FAILURES[type] ?? type, value: `每秒 ${formatNumber(count)}`, tone: 'bad' })),
    ];
  },
  knobs: [
    { title: '人數', keys: ['load.mode', 'load.users', 'load.spawnRate', 'load.curve'] },
    { title: '每個 user 怎麼送', keys: ['load.waitMin', 'load.waitMax', 'load.profile', 'load.timeoutMs'] },
    { title: '壓測工具本身', keys: ['load.client', 'load.processes'] },
    { title: '/healthz 旁觀者', keys: ['probe.enabled', 'probe.intervalMs', 'probe.timeoutMs'] },
  ],
  actions: (view) => (mayChange(view.state, 'load.users') && view.config.load.mode !== 'curve' && view.config.load.users < 5000
    ? [{ id: 'more-users', label: `加 ${userStep(view.config.load.users)} 個 users`, run: () => addUsers(view.session) }]
    : []),
});
