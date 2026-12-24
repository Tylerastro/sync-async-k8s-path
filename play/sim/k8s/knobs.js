/** Kubernetes knobs, in the same format as KNOBS in ../schema.js. */
const number = (key, label, unit, min, max, step, value, group, chapter, extra = {}) =>
  ({ key, label, type: 'number', unit, min, max, step, integer: Number.isInteger(step), default: value, group, chapter, ...extra });

const probe = (section, name, period, failureHelp) => [
  { key: `${section}.enabled`, label: `${name}Probe`, type: 'boolean', default: true, group: section, chapter: 3, help: failureHelp },
  number(`${section}.periodSec`, `${name} periodSeconds`, '秒', 1, 60, 1, period, section, 3),
  number(`${section}.timeoutSec`, `${name} timeoutSeconds`, '秒', 1, 30, 1, 2, section, 3),
  number(`${section}.failureThreshold`, `${name} failureThreshold`, '次', 1, 10, 1, 3, section, 3),
];

/** @type {readonly import('../schema.js').Knob[]} */
export const K8S_KNOBS = Object.freeze([
  number('k8s.replicas', 'replicas', '個', 0, 8, 1, 1, 'k8s', 3, { help: 'Deployment 要維持幾個 Pod。HPA 開著時由 HPA 決定，這裡只是起點。' }),
  number('k8s.cpuRequest', 'requests.cpu', '核', 0.1, 4, 0.1, 1, 'k8s', 3, { help: '排程器保留的量，也是 HPA 算 CPU 使用率的分母。' }),
  number('k8s.nodeCores', '節點 CPU', '核', 1, 32, 1, 10, 'k8s', 3, { help: '單節點。requests 加起來放不下時，新的 Pod 停在 Pending。' }),
  {
    key: 'k8s.strategy', label: '換版策略', type: 'enum', group: 'k8s', chapter: 3, default: 'RollingUpdate',
    options: [{ value: 'RollingUpdate', label: 'RollingUpdate' }, { value: 'Recreate', label: 'Recreate' }],
  },
  number('k8s.maxSurge', 'maxSurge', '個', 0, 4, 1, 1, 'k8s', 3, { help: '換版時最多多出幾個 Pod。' }),
  number('k8s.maxUnavailable', 'maxUnavailable', '個', 0, 4, 1, 0, 'k8s', 3, { help: '換版時可以少幾個可用的 Pod。和 maxSurge 同時是 0 時 Kubernetes 會拒絕，模型當成 1。' }),
  number('k8s.preStopSec', 'preStop sleep', '秒', 0, 30, 1, 5, 'k8s', 3, { help: '送出 SIGTERM 之前先睡幾秒，等 Service 不再把新連線送過來。' }),
  number('k8s.graceSec', 'terminationGracePeriodSeconds', '秒', 1, 120, 1, 30, 'k8s', 3, { help: '從 Pod 開始刪除就倒數，包含 preStop；時間到就 SIGKILL。' }),
  number('k8s.progressDeadlineSec', 'progressDeadlineSeconds', '秒', 10, 600, 10, 60, 'k8s', 3, { help: '換版這麼久沒有進展就標成 ProgressDeadlineExceeded，不會自動回滾。' }),
  {
    key: 'k8s.applyMode', label: '設定生效方式', type: 'enum', group: 'k8s', chapter: 3, default: 'inPlace',
    options: [{ value: 'inPlace', label: '立刻套用（模擬器的捷徑）' }, { value: 'rollout', label: '換版才生效（真實行為）' }],
    help: '真實的 Kubernetes 改 Pod template 會觸發換版。立刻套用只是為了方便觀察；workers、engine 數、預熱、PgBouncer 開關永遠會換版。',
  },

  ...probe('readiness', 'readiness', 5, '打 /readyz（會查一次 DB）。連續失敗：Pod 從 Service 拿掉，容器照跑。'),
  ...probe('liveness', 'liveness', 10, '打 /healthz（不碰 DB）。連續失敗：kubelet 重啟容器。'),

  { key: 'pgbouncer.enabled', label: 'PgBouncer', type: 'boolean', default: false, group: 'pgbouncer', chapter: 4, restarts: true, help: 'transaction pooling：交易期間才佔用一條 server 連線。' },
  number('pgbouncer.defaultPoolSize', 'DEFAULT_POOL_SIZE', '條', 1, 400, 1, 20, 'pgbouncer', 4, { help: 'PgBouncer 到 PostgreSQL 最多幾條 server 連線。' }),
  number('pgbouncer.maxClientConn', 'MAX_CLIENT_CONN', '條', 10, 5000, 10, 1000, 'pgbouncer', 4, { help: '所有 Pod 的 pool 加起來不能超過它。' }),
  number('db.reserved', '保留連線', '條', 0, 200, 5, 0, 'db', 4, { help: '留給 psql、監控、migration。只用在連線預算的計算，不影響模擬。' }),

  { key: 'hpa.enabled', label: 'HPA', type: 'boolean', default: false, group: 'hpa', chapter: 4 },
  number('hpa.min', 'minReplicas', '個', 1, 8, 1, 1, 'hpa', 4),
  number('hpa.max', 'maxReplicas', '個', 1, 8, 1, 4, 'hpa', 4),
  number('hpa.targetCpuPct', '目標 CPU 使用率', '%', 10, 100, 5, 60, 'hpa', 4, { help: '使用率 = CPU 用量 ÷ requests.cpu，所有 Pod 平均。' }),
  number('hpa.tolerancePct', '容忍度', '%', 0, 50, 1, 10, 'hpa', 4, { help: '預設 10%：目標 60% 時，平均超過 66% 才會擴。' }),
  number('hpa.syncSec', 'HPA 計算間隔', '秒', 5, 60, 5, 15, 'hpa', 4),
  number('hpa.scaleUpWindowSec', 'scaleUp 穩定窗', '秒', 0, 600, 15, 0, 'hpa', 4),
  number('hpa.scaleDownWindowSec', 'scaleDown 穩定窗', '秒', 0, 600, 15, 300, 'hpa', 4),
]);
