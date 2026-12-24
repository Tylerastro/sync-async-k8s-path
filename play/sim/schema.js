/** Knob definitions: the UI renders controls from them, the engine validates config and patches with them. */

export const BLOCK_TYPES = Object.freeze({
  awaitIO: { label: 'await asyncio.sleep', field: 'ms', min: 0, max: 10000, step: 10, default: 1000 },
  blockingIO: { label: 'time.sleep', field: 'ms', min: 0, max: 10000, step: 10, default: 1000 },
  cpu: { label: 'CPU 計算', field: 'ms', min: 0, max: 2000, step: 1, default: 85 },
  db: { label: 'DB 查詢', field: 'holdMs', min: 0, max: 5000, step: 10, default: 100 },
});

/**
 * @typedef {object} Knob
 * @property {string} key      dotted path in the config
 * @property {string} label    zh-Hant label
 * @property {'number'|'enum'|'boolean'|'curve'|'program'} type
 * @property {string} group    load | endpoint | server | pool | db | memory | probe
 * @property {number} chapter  chapter that introduces the knob
 * @property {string} [unit]
 * @property {number} [min] @property {number} [max] @property {number} [step] @property {boolean} [integer]
 * @property {{value: string, label: string}[]} [options]
 * @property {*} default
 * @property {string} [help]
 * @property {boolean} [restarts]  changing it live restarts the process, as a redeploy would
 */

/** @type {readonly Knob[]} */
export const KNOBS = Object.freeze([
  // --- traffic
  {
    key: 'load.mode', label: '流量模式', type: 'enum', group: 'load', chapter: 0, default: 'fixed',
    options: [{ value: 'fixed', label: '固定人數' }, { value: 'curve', label: '負載曲線' }],
  },
  { key: 'load.users', label: 'users', type: 'number', unit: '人', min: 0, max: 5000, step: 10, integer: true, default: 100, group: 'load', chapter: 0, help: 'closed-loop：每個 user 收到回應、等完 wait_time 才送下一個。' },
  { key: 'load.spawnRate', label: 'spawn rate', type: 'number', unit: '人/秒', min: 1, max: 1000, step: 1, default: 100, group: 'load', chapter: 0 },
  { key: 'load.curve', label: '負載曲線', type: 'curve', group: 'load', chapter: 2, default: [{ t: 0, users: 10 }, { t: 60, users: 10 }], help: '[{ t: 秒, users }]，點與點之間線性內插。' },
  { key: 'load.waitMin', label: 'wait_time 最短', type: 'number', unit: '秒', min: 0, max: 10, step: 0.1, default: 1, group: 'load', chapter: 0, help: 'waitMin = waitMax = 0 就是 constant(0)。' },
  { key: 'load.waitMax', label: 'wait_time 最長', type: 'number', unit: '秒', min: 0, max: 10, step: 0.1, default: 3, group: 'load', chapter: 0 },
  {
    key: 'load.profile', label: '請求組合', type: 'enum', group: 'load', chapter: 0, default: 'single',
    options: [
      { value: 'single', label: '只打你的端點' },
      { value: 'browse', label: '貼文 : 使用者 = 3 : 1（A1）' },
      { value: 'social', label: '貼文 : 使用者 : 發訊息 = 10 : 3 : 1（A8）' },
      { value: 'healthz', label: '只打 /healthz（A2）' },
    ],
  },
  {
    key: 'load.client', label: 'Locust client', type: 'enum', group: 'load', chapter: 0, default: 'fast',
    options: [{ value: 'fast', label: 'FastHttpUser' }, { value: 'http', label: 'HttpUser' }],
  },
  { key: 'load.processes', label: 'Locust processes', type: 'number', unit: '個', min: 1, max: 4, step: 1, integer: true, default: 1, group: 'load', chapter: 0 },
  { key: 'load.timeoutMs', label: '用戶端逾時', type: 'number', unit: 'ms', min: 500, max: 120000, step: 500, default: 60000, group: 'load', chapter: 1 },

  // --- endpoint
  {
    key: 'endpoint.kind', label: '端點寫法', type: 'enum', group: 'endpoint', chapter: 1, default: 'async',
    options: [{ value: 'async', label: 'async def' }, { value: 'sync', label: 'def' }],
  },
  { key: 'endpoint.program', label: '端點內容', type: 'program', group: 'endpoint', chapter: 1, default: [{ type: 'db', holdMs: 100 }] },

  // --- server
  { key: 'server.threadpool', label: 'threadpool', type: 'number', unit: '條', min: 1, max: 400, step: 1, integer: true, default: 40, group: 'server', chapter: 1, help: 'THREADPOOL_SIZE，只有 def 端點會用到。' },
  {
    key: 'server.layer', label: '資料存取層', type: 'enum', group: 'server', chapter: 2, default: 'orm',
    options: [{ value: 'raw', label: 'raw driver' }, { value: 'core', label: 'SQLAlchemy Core' }, { value: 'orm', label: 'ORM' }],
    help: '決定每個請求把 row 轉成物件的 CPU（A7）。',
  },
  { key: 'server.workers', label: 'uvicorn workers', type: 'number', unit: '個', min: 1, max: 4, step: 1, integer: true, default: 1, group: 'server', chapter: 4, restarts: true },
  { key: 'server.cpuLimit', label: 'CPU 上限', type: 'number', unit: '核', min: 0.1, max: 4, step: 0.1, default: 2, group: 'server', chapter: 3, help: '容器裡所有 worker 共用。一個 process 最多用到大約 1 核。' },

  // --- connection pool
  { key: 'pool.size', label: 'pool_size', type: 'number', unit: '條', min: 1, max: 200, step: 1, integer: true, default: 20, group: 'pool', chapter: 1, help: 'DB_POOL_SIZE，每個 engine 各一份。' },
  { key: 'pool.maxOverflow', label: 'max_overflow', type: 'number', unit: '條', min: 0, max: 50, step: 1, integer: true, default: 0, group: 'pool', chapter: 2 },
  { key: 'pool.timeoutMs', label: 'pool_timeout', type: 'number', unit: 'ms', min: 1000, max: 60000, step: 1000, default: 30000, group: 'pool', chapter: 2, help: '等連線超過這個時間就回 HTTP 500。' },
  { key: 'pool.engines', label: 'engine 數', type: 'number', unit: '個', min: 1, max: 2, step: 1, integer: true, default: 2, group: 'pool', chapter: 3, restarts: true, help: '靶機有 sync、async 兩個 engine，各開一個 pool。' },
  { key: 'pool.prewarm', label: '啟動時預熱連線池', type: 'boolean', default: true, group: 'pool', chapter: 3, restarts: true },

  // --- database
  { key: 'db.maxConnections', label: 'max_connections', type: 'number', unit: '條', min: 10, max: 500, step: 10, integer: true, default: 200, group: 'db', chapter: 2, help: '調到比已經開的連線還少時，PostgreSQL 會重啟，app 也跟著重啟、重新連線。' },

  // --- memory
  { key: 'memory.limitMiB', label: '記憶體上限', type: 'number', unit: 'MiB', min: 96, max: 2048, step: 16, integer: true, default: 256, group: 'memory', chapter: 2 },
  { key: 'memory.swapMiB', label: '上限之外的 swap', type: 'number', unit: 'MiB', min: 0, max: 2048, step: 16, integer: true, default: 256, group: 'memory', chapter: 2, help: '模型假設：Docker 沒設 memswap_limit 時，swap 額度等於記憶體上限。Kubernetes 預設是 0。' },
  {
    key: 'memory.restart', label: '容器結束後', type: 'enum', group: 'memory', chapter: 2, default: 'never',
    options: [{ value: 'never', label: '不重啟（compose 預設）' }, { value: 'always', label: '自動重啟' }],
  },
  { key: 'memory.restartMs', label: '重啟時間', type: 'number', unit: 'ms', min: 0, max: 60000, step: 500, default: 3000, group: 'memory', chapter: 2 },

  // --- bystander probe
  { key: 'probe.enabled', label: '/healthz 旁觀者', type: 'boolean', default: true, group: 'probe', chapter: 1 },
  { key: 'probe.intervalMs', label: '旁觀者間隔', type: 'number', unit: 'ms', min: 100, max: 10000, step: 100, default: 500, group: 'probe', chapter: 1 },
  { key: 'probe.timeoutMs', label: '旁觀者逾時', type: 'number', unit: 'ms', min: 500, max: 60000, step: 500, default: 5000, group: 'probe', chapter: 1 },
]);

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Read a dotted path. */
export function getPath(config, key) {
  return key.split('.').reduce((node, part) => node?.[part], config);
}

/** Build the nested patch for one knob: patchFor('pool.size', 50) -> { pool: { size: 50 } }. */
export function patchFor(key, value) {
  return key.split('.').reduceRight((inner, part) => ({ [part]: inner }), value);
}

function setPath(config, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  let node = config;
  for (const part of parts) node = node[part] ??= {};
  node[last] = value;
}

/** Default config for a knob list. */
export function defaultConfig(knobs = KNOBS) {
  const config = {};
  for (const knob of knobs) setPath(config, knob.key, clone(knob.default));
  return config;
}

/** Problem with a value for a knob, in zh-Hant, or null when it is valid. */
export function checkValue(knob, value) {
  switch (knob.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${knob.label}：需要數字`;
      if (value < knob.min || value > knob.max) return `${knob.label}：要在 ${knob.min} 到 ${knob.max} 之間`;
      if (knob.integer && !Number.isInteger(value)) return `${knob.label}：需要整數`;
      return null;
    case 'enum':
      return knob.options.some((o) => o.value === value) ? null : `${knob.label}：沒有「${value}」這個選項`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `${knob.label}：需要 true 或 false`;
    case 'curve': {
      if (!Array.isArray(value) || value.length === 0) return `${knob.label}：至少要一個點`;
      for (let i = 0; i < value.length; i++) {
        const { t, users } = value[i] ?? {};
        if (!Number.isFinite(t) || t < 0 || !Number.isFinite(users) || users < 0 || users > 5000) {
          return `${knob.label}：第 ${i + 1} 個點不合法`;
        }
        if (i > 0 && t < value[i - 1].t) return `${knob.label}：時間要由小到大`;
      }
      return null;
    }
    case 'program': {
      if (!Array.isArray(value) || value.length > 12) return `${knob.label}：最多 12 個積木`;
      for (const block of value) {
        const spec = Object.hasOwn(BLOCK_TYPES, block?.type) ? BLOCK_TYPES[block.type] : null;
        if (!spec) return `${knob.label}：沒有「${block?.type}」這種積木`;
        const ms = block[spec.field];
        if (!Number.isFinite(ms) || ms < spec.min || ms > spec.max) return `${spec.label}：要在 ${spec.min} 到 ${spec.max} ms 之間`;
        if (block.cpuMs != null && !(block.cpuMs >= 0 && block.cpuMs <= 2000)) return `${spec.label}：cpuMs 不合法`;
        if (block.rows != null && !(block.rows >= 0 && block.rows <= 10000)) return `${spec.label}：rows 不合法`;
      }
      return null;
    }
    default:
      return `未知的旋鈕型別：${knob.type}`;
  }
}

/**
 * Merge a partial config into a base and validate. Unknown keys and invalid values throw a RangeError whose
 * `errors` property lists { key, message }.
 * @returns {{ config: object, changed: string[] }} a new config and the dotted keys whose value changed
 */
export function mergeConfig(base, patch, knobs = KNOBS) {
  const config = clone(base);
  const byKey = new Map(knobs.map((knob) => [knob.key, knob]));
  const errors = [];
  const changed = [];
  const visit = (node, prefix) => {
    for (const [part, value] of Object.entries(node)) {
      const key = prefix + part;
      const knob = byKey.get(key);
      if (knob) {
        const message = checkValue(knob, value);
        if (message) errors.push({ key, message });
        else if (JSON.stringify(getPath(config, key)) !== JSON.stringify(value)) {
          setPath(config, key, clone(value));
          changed.push(key);
        }
      } else if (value && typeof value === 'object' && !Array.isArray(value) && knobs.some((k) => k.key.startsWith(`${key}.`))) {
        visit(value, `${key}.`);
      } else {
        errors.push({ key, message: `沒有這個旋鈕：${key}` });
      }
    }
  };
  visit(patch, '');
  if (errors.length === 0 && config.load && config.load.waitMin > config.load.waitMax) {
    errors.push({ key: 'load.waitMin', message: 'wait_time：最短不能大於最長' });
  }
  if (errors.length > 0) {
    const error = new RangeError(errors.map((e) => e.message).join('；'));
    error.errors = errors;
    throw error;
  }
  return { config, changed };
}

/** Full, validated config from a partial one. */
export function normalizeConfig(partial = {}, knobs = KNOBS) {
  return mergeConfig(defaultConfig(knobs), partial, knobs).config;
}

/** The weighted endpoints that a config sends traffic to. */
export function endpointsFor(config) {
  const { kind, program } = config.endpoint;
  const prefix = `/${kind}`;
  const main = { name: `${prefix}/posts`, kind, program, weight: 1 };
  const users = { name: `${prefix}/users`, kind, program: [{ type: 'db', holdMs: 0, rows: 50 }], weight: 1 };
  const message = { name: `${prefix}/message`, kind, program: [{ type: 'db', holdMs: 0, rows: 1 }], weight: 1 };
  switch (config.load.profile) {
    case 'browse':
      return [{ ...main, weight: 3 }, users];
    case 'social':
      return [{ ...main, weight: 10 }, { ...users, weight: 3 }, message];
    case 'healthz':
      return [{ name: '/healthz', kind: 'async', program: [], weight: 1 }];
    default:
      return [{ ...main, name: '你的端點' }];
  }
}
