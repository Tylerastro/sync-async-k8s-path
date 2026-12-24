/** The app container of the single-container environment: its uvicorn worker processes, and the CPU and memory they share. */
import { mayChange, mayTrigger } from '../canvas/offers.js';
import { formatMs, formatNumber } from '../format.js';
import { registerLinks, registerNodeKind } from '../registry.js';
import { workerWarning } from './budget.js';
import { levelOf, percent } from '../canvas/gauge.js';
import { addBlock, describeAdd } from './handler-program.js';
import { lately } from './lately.js';
import { idlePoolOf, loopState, poolOf, processFigures, processRow } from './process-model.js';
import { memoryState } from './resources.js';

/** Why a container is not running, in words. The picture of each is in drawDown(). */
const DOWN = {
  oom: { text: '記憶體用完，被終止', note: '記憶體超過上限和 swap，容器不見了。所有請求都失敗' },
  killed: { text: '被終止了', note: '有人終止了容器。所有請求都失敗' },
  startup_failed: { text: '起不來', note: '啟動時要先開好連線池，PostgreSQL 給不出那麼多連線' },
};
const downOf = (container) => DOWN[container.exitReason] ?? { text: '沒有在跑', note: '所有請求都失敗' };

const containerOf = (view, node) => view.topo.containers.find((c) => c.id === node.id) ?? view.topo.containers[0];
const cpuOf = (view, container) => container.processes.reduce((sum, p) => sum + view.cpuOf(p.id), 0);
/** What the container can use at most: its limit, or a core for each process if that is less. */
const cpuRoom = (view, container) => 100 * Math.min(view.config.server.cpuLimit, Math.max(1, container.processes.length));
const memoryOf = (view, container) => memoryState(container, view.config.memory.swapMiB);
const throttled = (view, container) => lately(view, `throttled ${container.id}`, container.throttledPeriods, 1200);
const justStarted = (view, container) => lately(view, `restarts ${container.id}`, container.restarts, 3000);

/** Seconds until an automatic restart and how far along it is, or null when nobody starts it again. */
function comeback(view, container) {
  const seen = view.memo(`down ${container.id}`, () => ({ since: null }));
  if (container.state === 'running') seen.since = null;
  else seen.since ??= view.snapshot.t;
  const { restart, restartMs } = view.config.memory;
  if (seen.since === null || restart !== 'always') return null;
  const left = Math.max(0, seen.since + restartMs - view.snapshot.t);
  return { left, share: restartMs > 0 ? 1 - left / restartMs : 1 };
}

registerNodeKind({
  id: 'app',
  order: 40,
  runsHandler: true, // the handler board stands above it
  instances: (view) => (view.topology === 'compose' ? view.topo.containers.map((c) => ({ id: c.id })) : []),
  chip(view, node) {
    const container = containerOf(view, node);
    if (container.state !== 'running') {
      const back = comeback(view, container);
      const { text, note } = downOf(container);
      return { title: '容器 app', figure: back ? `${formatMs(back.left)}後重啟` : text, status: 'bad', note: back ? `${text}，正在重啟。${note}` : note };
    }
    const cpu = cpuOf(view, container);
    const states = container.processes.map((p) => loopState(view, p));
    const { status: memory } = memoryOf(view, container);
    const queue = container.processes.reduce((sum, p) => sum + p.threads.queued + (poolOf(view, p)?.waiting ?? 0) + p.loop.queued, 0);
    const [status, note] = states.includes('blocked') ? ['bad', 'event loop 被卡住']
      : memory === 'over' ? ['bad', '記憶體超過上限，整個容器都變慢']
      : justStarted(view, container) ? ['busy', `剛重啟，這是第 ${container.restarts} 次`]
      : throttled(view, container) ? ['warn', 'CPU 用到上限，被暫停']
      : queue > 5 ? ['warn', `${formatNumber(queue)} 個請求在排隊`]
      : view.snapshot.t === 0 ? ['off', '等流量進來'] : ['ok', '沒有明顯的隊伍'];
    const n = container.processes.length;
    return { title: '容器 app', figure: `CPU ${formatNumber(cpu)}%`, spare: true, share: cpu / cpuRoom(view, container), status, note: n > 1 ? `${n} 個 worker，${note}` : note };
  },
  drops: [{
    id: 'append',
    accepts: (payload) => payload.kind === 'new-block',
    preview: (payload, view) => describeAdd(view.session, payload.item),
    drop: (payload, view) => addBlock(view.session, payload.item),
  }, {
    id: 'worker',
    accepts: (payload, view) => payload.kind === 'worker' && view.config.server.workers < 4,
    preview: (payload, view) => `uvicorn workers ${view.config.server.workers} 改成 ${view.config.server.workers + 1}，容器會重啟${workerWarning(view.config, view.topology)}`,
    drop: (payload, view) => view.session.set('server.workers', view.config.server.workers + 1),
  }],
  /** What can be taken away here is a worker. The last one stays. */
  remove(view) {
    const { workers } = view.config.server;
    if (workers < 2 || !mayChange(view.state, 'server.workers')) return null;
    return { label: '拿掉一個 worker', run: () => view.session.set('server.workers', workers - 1) };
  },
  about: '跑 FastAPI 的容器。每個 uvicorn worker 是一個 process，各有一條 event loop、一個 threadpool 和自己的連線池；請求只會在這三個地方的前面排隊。卡片上一個零件一塊，紅色是滿了、而且有人在等。CPU 和記憶體是所有 worker 共用的。',
  figures(view, node) {
    const container = containerOf(view, node);
    if (container.state !== 'running') {
      const back = comeback(view, container);
      return [
        { label: '狀態', value: downOf(container).text, tone: 'bad', gauge: { value: '停了', more: downOf(container).text, level: 'full' } },
        ...(back ? [{ label: '自動重啟', value: `${formatMs(back.left)}後`, share: back.share, tone: 'warn' }] : [{ label: '自動重啟', value: '不會', tone: 'off' }]),
      ];
    }
    const cpu = cpuOf(view, container);
    const memory = memoryOf(view, container);
    const { processes } = container;
    const stopped = throttled(view, container);
    const total = (read) => processes.reduce((sum, p) => sum + read(p), 0);
    const queued = (n) => (n > 0 ? `，排隊 ${formatNumber(n)}` : '');
    /** One line and one block for what all workers have together. */
    const summed = (label, name, tone, used, room, waiting) => ({ label, value: `${formatNumber(used)} / ${formatNumber(room)}${queued(waiting)}`, tone, brief: { label: name }, gauge: { value: percent(room > 0 ? used / room : 0), more: `${formatNumber(used)} / ${formatNumber(room)}${queued(waiting)}`, level: levelOf(room > 0 ? used / room : 0, { waiting, queues: true }) } });
    const pools = processes.map((p) => poolOf(view, p)).filter(Boolean);
    const idle = processes.reduce((sum, p) => sum + (idlePoolOf(view, p)?.open ?? 0), 0);
    return [
      { label: 'CPU', value: `${formatNumber(cpu)}%，上限 ${formatNumber(view.config.server.cpuLimit * 100)}%${stopped ? '，被暫停' : ''}`, share: cpu / cpuRoom(view, container), tone: stopped || cpu >= 90 * cpuRoom(view, container) / 100 ? 'bad' : 'plain', gauge: { value: `${formatNumber(cpu)}%`, more: stopped ? '用到上限，被暫停' : `上限 ${formatNumber(view.config.server.cpuLimit * 100)}%`, level: levelOf(cpu / cpuRoom(view, container), { stuck: stopped }) } },
      ...(processes.length === 1 ? processFigures(view, processes[0]) : [
        ...processes.map((process, i) => processRow(view, process, `w${i} event loop`)),
        ...(pools.length > 0 ? [summed(`連線池，${pools.length} 個合計`, '連線池', 'db', pools.reduce((s, p) => s + p.inUse, 0), pools.reduce((s, p) => s + p.size + p.maxOverflow, 0), pools.reduce((s, p) => s + p.waiting, 0))] : []),
        ...(view.config.endpoint.kind === 'sync' ? [summed(`threadpool，${processes.length} 個合計`, 'threadpool', 'sync', total((p) => p.threads.inUse), total((p) => p.threads.total), total((p) => p.threads.queued))] : []),
        ...(idle > 0 ? [{ label: '另一個 engine 的池', value: `開著 ${formatNumber(idle)}，沒人借`, tone: 'off' }] : []),
      ]),
      { label: '記憶體', value: `${formatNumber(container.memoryMiB)} / ${formatNumber(container.memoryLimitMiB)} MiB`, share: memory.share, tone: { ok: 'ok', high: 'warn', over: 'bad' }[memory.status], gauge: { value: percent(memory.share), more: `${formatNumber(container.memoryMiB)} / ${formatNumber(container.memoryLimitMiB)} MiB`, level: { ok: 'ok', high: 'warn', over: 'full' }[memory.status] } },
      ...(memory.over > 0 ? [{ label: '超過上限，放到 swap', value: memory.hasSwap ? `${formatNumber(memory.over)} / ${formatNumber(view.config.memory.swapMiB)} MiB` : '沒有 swap', share: memory.swapShare, tone: 'bad' }] : []),
      ...(container.restarts > 0 ? [{ label: '重啟過', value: `${formatNumber(container.restarts)} 次`, tone: 'warn' }] : []),
    ];
  },
  knobs: [
    { title: '端點', keys: ['endpoint.kind', 'server.layer'] },
    { title: 'process 和 threadpool', keys: ['server.threadpool', 'server.workers'] },
    { title: '連線池', keys: ['pool.size', 'pool.maxOverflow', 'pool.timeoutMs', 'pool.engines', 'pool.prewarm'] },
    { title: '容器的 CPU 和記憶體', keys: ['server.cpuLimit', 'memory.limitMiB', 'memory.swapMiB', 'memory.restart', 'memory.restartMs'] },
  ],
  actions(view, node) {
    const down = containerOf(view, node).state !== 'running';
    const may = (id) => mayTrigger(view.state, id);
    return [
      may('inject-block') && !down && { id: 'inject-block', label: '送一個 time.sleep(1)', hint: '多送一個請求，它在 async def 裡呼叫 time.sleep(1)，卡住 event loop 一秒', run: () => view.session.trigger({ type: 'inject', kind: 'async', block: { type: 'blockingIO', ms: 1000 } }) },
      may('restart') && { id: 'restart', label: down ? '啟動容器' : '重啟容器', hint: '所有連線會斷開重連', run: () => view.session.trigger({ type: 'restart' }) },
      may('kill') && !down && { id: 'kill', label: '終止容器', hint: '像 docker kill：進行中的請求全部失敗', run: () => view.session.trigger({ type: 'kill' }) },
    ].filter(Boolean);
  },
  mirror: 'handler',
});

registerLinks({
  id: 'compose',
  links(view, nodes) {
    if (view.topology !== 'compose') return [];
    return view.topo.containers.flatMap(({ id }) => [{ from: 'locust', to: id }, ...(nodes.has('db') ? [{ from: id, to: 'db' }] : [])]);
  },
});
