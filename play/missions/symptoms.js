/** 「看到什麼 → 瓶頸是誰 → 調哪個旋鈕」, copied from course/04-scale-out.md (symptoms.test.js compares them). `scenario` is the lab run that shows the symptom, `patch` what the sandbox changes to show it sooner. */
export const SYMPTOMS = Object.freeze([
  {
    see: '每個 Pod 的 CPU 接近 limit（1 核）、RPS 不再漲、p95 隨 users 上升',
    who: '每個 process 的 CPU',
    knob: '加 replicas（或 HPA）；降每請求 CPU',
    proof: 'C1：1 → 4 Pod 是理想線性的 94%',
    scenario: 'c1_pods1',
  },
  {
    see: '單一 Pod 的 CPU 用不到 limit、節流 ≈ 0，加大 limit 沒有用',
    who: '單一 Python process 的上限',
    knob: '不要加 limit，加 process',
    proof: 'B2：limit 1 → 2 核，RPS 519 → 516',
    scenario: 'b2_async_cpu2',
  },
  {
    see: 'CPU 低、p95 高、RPS 卡在 pool ÷ 佔用時間',
    who: '連線池（每個 Pod 的 pool）',
    knob: '加大 pool（先算預算）、縮短交易',
    proof: 'A5；C2 S 組直連 712 RPS ≈ 80 條 ÷ 0.1 s',
    scenario: 'c2_s_direct',
  },
  {
    see: 'Ready 的 Pod 少於 replicas、log 有 `too many clients`',
    who: '連線預算',
    knob: '降 pool、加 PgBouncer、提高 `max_connections`',
    proof: 'C1 overflow：3 / 4 Ready、0 失敗',
    scenario: 'c1_overflow',
  },
  {
    see: 'rollout 卡住、`ProgressDeadlineExceeded`',
    who: '換版時的連線預算（replicas + maxSurge）',
    knob: '降 pool、maxSurge 0 + maxUnavailable 1',
    proof: 'B4 deadlock',
    scenario: 'b4_deadlock',
  },
  {
    see: 'PgBouncer 裡 `cl_waiting` 很多、`maxwait` 上升、PG 連線 = DEFAULT_POOL_SIZE',
    who: 'server 連線數',
    knob: '加大 `DEFAULT_POOL_SIZE`（≤ max_connections）、縮短交易',
    proof: 'C2：server 20 → 80，187 → 728 RPS',
    scenario: 'c2_s_pgb20',
  },
  {
    see: 'HPA 擴出新 Pod，新 Pod CPU 很低、舊 Pod 很忙；HPA 看到的平均低於目標',
    who: '連線層級的負載平衡：keep-alive 連線留在舊 Pod',
    knob: '提高 `minReplicas`、讓 HPA 早點擴（降低目標）；限制連線壽命或用逐請求分流的 L7 負載平衡（後兩者本課程未實測）',
    proof: 'C3：2,000 users 時 86% 與 41%，HPA 看到的平均 51–58%，停在 2 個 Pod',
    scenario: 'c3_hpa',
  },
  {
    see: 'CPU 低、p95 高、HTTP 500（`QueuePool … timeout`），HPA 不動',
    who: '連線池，不是 CPU',
    knob: '先修 pool 與交易長度；擴展指標改用延遲或排隊長度（本課程未實測）',
    proof: 'C3 pool 5：CPU 20–25%、p95 15–30 s、HPA 整輪 1 個 Pod',
    scenario: 'c3_hpa_pool5',
    // Everybody connects before the Pod turns NotReady, so they queue in the pool. On the lab's steps most of the simulated
    // users arrive too late and hang on connect instead (gap pool5-failures).
    patch: { load: { mode: 'fixed', users: 3000, spawnRate: 1000 } },
  },
  {
    see: '加 Pod、加 limit，RPS 都不變；或 Locust 回報 `OSError(99)`',
    who: '攻擊端（Locust 的 CPU、連線數、DNS、本機 port）',
    knob: '在 Pod 裡數連線、看 Locust CPU 與 TIME_WAIT；打 ClusterIP、放寬攻擊機的本機 port 範圍',
    proof: 'C3 第一次跑：1 與 4 個 Pod 都是 479–492 RPS；第二次：本機 port 用完',
  },
  {
    see: 'PostgreSQL 的 CPU 接近它的上限',
    who: '資料庫本身',
    knob: '查詢優化、加 read replica、加大 DB',
    proof: '本課程沒有到達（C1 4 Pod 時 33%）',
  },
]);
