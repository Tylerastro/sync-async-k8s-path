/**
 * The course's back-of-the-envelope equations, filled in with the running simulation. DOM-free; formula-strip.js draws them.
 *
 * read({ bucket, config }) -> { terms, bars, note } or null while there is nothing to compute.
 *   terms  [{ value, label } | { op }]  the equation, left to right; `main: true` marks the result
 *   bars   [{ label?, parts: [{ share 0..1, tone, text }] }]  tones: wait | work | think | full | idle
 *   note   one sentence that reads the result (rich text)
 * Everything here is computed from the simulator, so it is 模擬, never 實測.
 */
import { formatCompact, formatMs, formatNumber } from './format.js';

const seconds = (ms) => (ms / 1000).toFixed(ms < 1000 ? 3 : 1);
const thinkSeconds = ({ load }) => (load.waitMin + load.waitMax) / 2;
const op = (sign) => ({ op: sign });

export const FORMULAS = {
  little: {
    label: "Little's Law",
    title: '一個 user 繞一圈',
    read({ bucket: b, config }) {
      if (!(b.rpsWindow > 0)) return null;
      const think = thinkSeconds(config);
      const reply = b.avgWindowMs / 1000;
      const lap = reply + think;
      const product = b.rpsWindow * lap;
      const steady = Math.abs(product / b.users - 1) < 0.1;
      return {
        terms: [
          { value: formatCompact(b.rpsWindow), label: 'RPS' }, op('× ('),
          { value: seconds(b.avgWindowMs), label: '回應 秒' }, op('＋'),
          { value: String(Number(think.toFixed(2))), label: '間隔 秒' }, op(') ='),
          { value: formatNumber(product), label: `users，實際 ${formatNumber(b.users)}`, main: true },
        ],
        bars: [{
          parts: [
            { share: reply / lap, tone: 'wait', text: `等回應 ${formatNumber((reply / lap) * 100)}%` },
            { share: think / lap, tone: 'think', text: `間隔 ${formatNumber((think / lap) * 100)}%` },
          ],
        }],
        note: steady
          ? think > reply ? '大部分時間花在等待間隔，所以 RPS 由 users 和 `wait_time` 決定，不是靶機。' : '幾乎都在等回應，RPS 由靶機的速度決定。'
          : '人數或延遲還在變，兩邊要等穩定下來才會相等。',
      };
    },
  },

  sides: {
    label: '兩邊的 CPU',
    title: '誰的 CPU 先滿',
    read({ bucket: b, config }) {
      const rps = b.rps + b.failRps;
      if (!(rps > 0)) return null;
      const { processes } = config.load;
      const cost = (b.attackerCpuPct * 10) / rps;
      const attacker = b.attackerCpuPct / (100 * processes);
      const target = Math.max(0, ...b.processes.map((p) => p.cpuPct)) / 100;
      return {
        terms: [
          { value: '1,000', label: 'ms，一顆核心一秒' }, op('÷'),
          { value: cost.toFixed(3), label: 'ms，Locust 發一個請求' }, op('='),
          { value: formatNumber(1000 / cost), label: 'RPS，一個 Locust process 的上限', main: true },
        ],
        bars: [
          { label: 'Locust', parts: [{ share: attacker, tone: attacker > 0.95 ? 'full' : 'work', text: `${formatNumber(b.attackerCpuPct)}% / ${processes * 100}%` }] },
          { label: '靶機', parts: [{ share: target, tone: target > 0.95 ? 'full' : 'work', text: `${formatNumber(target * 100)}% / 100%` }] },
        ],
        note: attacker > 0.95
          ? 'Locust 先滿。這個 RPS 是壓測工具的上限，靶機的上限還沒量到。'
          : target > 0.95 ? '換靶機滿了：一個 worker 就是一顆核心。這時量到的才是服務。' : '兩邊都還有餘裕。',
      };
    },
  },

  pool: {
    label: '連線池',
    title: '一條連線被佔多久',
    read({ bucket: b, config }) {
      const query = config.endpoint.program.reduce((sum, block) => sum + (block.type === 'db' ? block.holdMs : 0), 0);
      const size = (config.pool.size + config.pool.maxOverflow) * b.processes.length;
      if (!(b.rpsWindow > 0) || query === 0 || size === 0) return null;
      const drained = b.poolInUse >= 0.9 * size && b.poolWaiting >= 1;
      const held = (b.poolInUse / b.rpsWindow) * 1000;
      const other = Math.max(0, held - query);
      return {
        terms: [
          { value: formatNumber(b.poolInUse), label: `條借出中，共 ${formatNumber(size)}` }, op('÷'),
          { value: formatCompact(b.rpsWindow), label: 'RPS' }, op('='),
          { value: formatMs(held), label: '每條被一個請求佔住', main: true },
        ],
        bars: [{
          parts: [
            { share: Math.min(1, query / held), tone: 'wait', text: `查詢 ${formatMs(query)}` },
            { share: other / held, tone: 'work', text: `其他 ${formatMs(other)}` },
          ],
        }],
        note: drained
          ? `池子借光了，${formatNumber(b.poolWaiting)} 個請求在等。RPS 的上限就是連線數 ÷ 佔用時間。`
          : '池子還有空位，瓶頸在別的地方。',
      };
    },
  },

  cpu: {
    label: '一顆核心',
    title: '一顆核心的一秒',
    read({ bucket: b }) {
      const rps = b.rps + b.failRps;
      if (!(rps > 0) || !(b.cpuPct > 0)) return null;
      const n = Math.max(1, b.processes.length);
      const cost = (b.cpuPct * 10) / rps;
      const used = b.cpuPct / 100 / n;
      return {
        terms: [
          { value: formatNumber(1000 * n), label: n > 1 ? `ms，${n} 個 process` : 'ms，一個 process' }, op('÷'),
          { value: cost.toFixed(2), label: 'ms，每請求 CPU' }, op('='),
          { value: formatNumber((1000 * n) / cost), label: 'RPS，不可能超過', main: true },
        ],
        bars: [{
          parts: [
            { share: Math.min(1, used), tone: used > 0.95 ? 'full' : 'work', text: `用掉 ${formatNumber(b.cpuPct * 10)} ms` },
            { share: Math.max(0, 1 - used), tone: 'idle', text: '' },
          ],
        }],
        note: used > 0.9
          ? `現在 ${formatCompact(rps)} RPS，這顆核心快用完了。`
          : `現在 ${formatCompact(rps)} RPS。沒碰到上限，但請求已經要輪流等 event loop：剛才最久等了 ${formatMs(b.loopLagMs)}。`,
      };
    },
  },

  demand: {
    label: '需求和處理量',
    title: '需求和處理量',
    read({ bucket: b, config }) {
      const think = thinkSeconds(config);
      if (think === 0 || !(b.users > 0)) return null;
      const demand = b.users / think;
      const done = Math.min(1, b.rps / demand);
      return {
        terms: [
          { value: formatNumber(b.users), label: 'users' }, op('÷'),
          { value: String(Number(think.toFixed(2))), label: '間隔 秒' }, op('='),
          { value: formatNumber(demand), label: '個/秒，馬上回應時的需求', main: true },
        ],
        bars: [{
          parts: [
            { share: done, tone: 'wait', text: `做完 ${formatCompact(b.rps)}` },
            { share: 1 - done, tone: 'idle', text: done < 0.85 ? `還差 ${formatNumber(demand - b.rps)}` : '' },
          ],
        }],
        note: b.processes.length === 0 ? '靶機不在了，送出去的請求全部失敗。' : done > 0.85
          ? `幾乎都做得完。靶機裡同時有 ${formatNumber(b.inflight)} 個請求。`
          : `做不完的不會消失：${formatNumber(b.inflight)} 個請求積在靶機裡，每一個都佔記憶體。`,
      };
    },
  },
};
