/** One-line definitions, word for word from the course. A mission lists the ones it needs in `terms`. */
const CH0 = 'course/00-measure.md';
const CH1 = 'course/01-sync-vs-async.md';
const CH2 = 'course/02-async-limits.md';
const CH3 = 'course/03-kubernetes.md';
const CH4 = 'course/04-scale-out.md';
const CH5 = 'course/05-next.md';

/** term -> { text (rich), source } */
export const GLOSSARY = Object.freeze({
  RPS: { text: '每秒完成的請求數', source: CH0 },
  p95: { text: '每 20 個請求就有 1 個比這更慢', source: CH0 },
  users: { text: 'Locust 的虛擬使用者。每個 user 是一個迴圈：送出請求 → 等回應 → 等 `wait_time` → 送下一個。', source: CH0 },
  併發: { text: '同一個瞬間「正在處理中」的請求數', source: CH0 },
  'event loop': { text: '一個單執行緒的排程迴圈，輪流執行「現在可以往下跑」的工作', source: CH1 },
  await: { text: '這個 coroutine 把自己掛起，event loop 去跑別的請求', source: CH1 },
  threadpool: { text: '由 anyio 管理，預設最多 40 條 thread 同時執行', source: CH1 },
  GIL: { text: '同一個 process 裡，同一時間只有一條 thread 能執行 Python 程式碼', source: CH1 },
  worker: { text: '1 個 uvicorn worker，也就是一個 Python process', source: CH1 },
  連線池: { text: '每個 Pod 裡的每個 worker、每個 engine 都有一個連線池，池子最多開到 `pool_size + max_overflow` 條', source: CH3 },
  ORM: { text: '把資料庫的 row 轉成 Python 物件', source: CH2 },
  Pod: { text: '一起排程的一組容器，K8s 調度的最小單位；這門課一個 Pod 就是一個靶機容器', source: CH3 },
  Deployment: { text: '宣告「要幾個一樣的 Pod、用哪個 template」，負責補齊與換版', source: CH3 },
  Service: { text: '固定的名稱與虛擬 IP，把流量分給 label 相符、而且 Ready 的 Pod', source: CH3 },
  kubelet: { text: '每個節點上負責啟動容器、執行 probe、重啟容器的程式', source: CH3 },
  'CPU limit': { text: '每 100 ms 一個週期，最多用 `limit × 100 ms` 的 CPU 時間，用完就被暫停到下一個週期，這叫節流（throttling）', source: CH3 },
  readinessProbe: { text: 'readinessProbe 失敗，Pod 被拿出 Service 的後端名單，不再分到新連線，容器照跑', source: CH3 },
  livenessProbe: { text: 'livenessProbe 失敗，kubelet 重啟容器', source: CH3 },
  rollout: { text: 'Pod template 改變時，Deployment 把舊 Pod 換成新 Pod 的過程', source: CH3 },
  Recreate: { text: '先全部停掉再重建', source: CH3 },
  preStop: { text: '舊 Pod 收到 SIGTERM 之前先睡 5 秒，等 kube-proxy 把它從 Service 拿掉', source: CH3 },
  CrashLoopBackOff: { text: '容器反覆啟動失敗時的狀態，kubelet 每次重試前等得越來越久', source: CH3 },
  PgBouncer: { text: '夾在 app 和 PostgreSQL 中間的連線池', source: CH4 },
  'transaction pooling': { text: '只有交易進行中，PgBouncer 才借一條真正的 PostgreSQL 連線（server 連線），交易結束立刻收回', source: CH4 },
  HPA: { text: 'Horizontal Pod Autoscaler，依指標自動增減 Pod 數', source: CH5 },
  'keep-alive 連線': { text: '連線建立時落在哪個 Pod，之後每個請求都送到那裡', source: CH4 },
});
