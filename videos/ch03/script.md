# 第 3 章　搬上 Kubernetes：同一台靶機、新的規則　講稿

> 由 `script.toml` 產生，不要手改；改講稿請改 `script.toml` 後重跑 `uv run --group video python -m videokit render ch03`。

- 全長 **03:49.1**，12 段；時間軸來源：依字數估算（每秒約 4 字，含標點停頓）。
- 逐段錄音：每段存成 `audio/<段id>.(wav|m4a|mp3)`，例如 `audio/hook.wav`，再跑 `uv run --group video python -m videokit dub ch03`：每段長度會依錄音調整、重新算圖。
- 一次錄完整支：照下表的時間點念，存成 `audio/full.(wav|m4a|mp3)`，跑同一條 `dub` 指令，直接合成、不重算。
- 起訖是這段畫面在影片裡的時間；「開口」是旁白開始的時間點。

## 01　`hook`　00:00.0 – 00:11.5

開口 00:00.4・本段 11.5 秒・預估朗讀 10.3 秒

> 第 2 章最後問：開多個 worker 不就好了？加 process 之前，先把同一台靶機原封不動搬上 Kubernetes。

畫面：第 2 章結尾的問題「那開多個 worker 不就好了？」淡出；compose 的靶機容器方塊滑到右邊，外框變成 Pod、外面再套上 Deployment 的虛線框。

## 02　`objects`　00:11.5 – 00:30.4

開口 00:11.9・本段 18.9 秒・預估朗讀 17.7 秒

> Pod 是調度的最小單位，這裡一個 Pod 就是一個靶機容器。Deployment 宣告要幾個一樣的 Pod，少了會補，也負責換版。Service 給一個固定名稱，把新連線分給 Ready 的 Pod。

畫面：叢集示意：左邊 Locust users，中間 Service（列出 endpoints），右邊 Deployment 框裡 2 個 Pod，最右 PostgreSQL。請求點沿著連線經過 Service 走到 Pod。三個名詞依序亮起並各配一行說明。

## 03　`b1`　00:30.4 – 00:46.1

開口 00:30.8・本段 15.7 秒・預估朗讀 14.5 秒

> B1 先看搬家的成本：兩邊各跑兩次，K8s 平均低 6%，但同一個平台重跑一次，差距一樣大。分不出是搬家的成本還是雜訊。

畫面：B1：async 四輪依執行順序（compose、K8s、K8s、compose）的 RPS 長條，同平台兩次之間標出差距。條件：200 users、delay_ms=50、pool 50、1 個 worker。

## 04　`b2_mech`　00:46.1 – 01:03.8

開口 00:46.5・本段 17.7 秒・預估朗讀 16.4 秒

> K8s 的 CPU limit 不是核心數，而是配額：每 100 毫秒一個週期，limit 0.5 核，每個週期就只能跑 50 毫秒，用完就被暫停到下一個週期，這叫節流。

畫面：CFS 配額示意：時間軸切成 100 ms 的週期，三列 limit 0.5／1／2 核。process 在每個週期裡跑，limit 0.5 時跑到 50 ms 配額用完，剩下的時間標紅「節流」。

## 05　`b2_result`　01:03.8 – 01:31.5

開口 01:04.2・本段 27.7 秒・預估朗讀 26.6 秒

> B2 把 limit 從 0.5 調到 2 核。0.5 到 1 核，async 從 307 漲到 519，因為 0.5 核時九成五的週期被節流。1 到 2 核是 516，沒有再漲：async 在 1 核時就沒被節流，只用了 0.77 核。加大單一 Pod 的 limit，買不到吞吐量。

畫面：B2：limit 0.5／1／2 核的 async、sync RPS 長條（兩次平均），下面一列是被節流的週期比例，再下面是實際用掉的核心數。條件：200 users、delay_ms=50、pool 50。

## 06　`b3_mech`　01:31.5 – 01:45.5

開口 01:31.9・本段 14.0 秒・預估朗讀 11.5 秒

> 接著是健康檢查。readiness 失敗，Pod 被拿出 Service 的名單，不再分到新連線；liveness 失敗，kubelet 重啟容器。

畫面：一個 Pod 下方兩個 probe 燈。readiness 變紅：Service 的 endpoints 把它劃掉，新連線不再進來，容器照跑。liveness 變紅：Pod 重啟，↻ 加一。

## 07　`b3_result`　01:45.5 – 02:08.0

開口 01:45.9・本段 22.5 秒・預估朗讀 21.2 秒

> B3 打 A3 那個卡住 event loop 的端點，150 秒最多做完 150 個。有 liveness 的那輪重啟 4 次，主端點只成功 131 個；沒有 liveness 反而有 147 個。重啟只會切斷排隊中的請求。

畫面：B3 兩條 150 秒的時間軸：有 liveness（Ready 斷斷續續、4 個重啟記號）與只有 readiness（第 14 秒起一直 NotReady）。右邊主端點成功數 131 對 147，上方虛線是上限 150。

## 08　`b3_keepalive`　02:08.0 – 02:26.1

開口 02:08.4・本段 18.1 秒・預估朗讀 16.9 秒

> 沒有 liveness 那輪，Pod 第 14 秒就 NotReady，新連線大多被拒絕，之後卻還有請求陸續成功。NotReady 只擋新連線；這些請求，推論是走早就建立的 keep-alive 連線。

畫面：Pod 標成 NotReady、Service 的 endpoints 是空的。新的連線走到 Service 大多被打 ×（Connection refused；另有 15 次連線逾時）；兩條早就建立的 keep-alive 連線仍直通 Pod，請求點慢慢地照樣往返。

## 09　`b4_mech`　02:26.1 – 02:42.1

開口 02:26.5・本段 16.0 秒・預估朗讀 12.6 秒

> 最後是換版。RollingUpdate 先多起一個新 Pod，Ready 了才停一個舊的；舊 Pod 停下前先 preStop 睡 5 秒，等 Service 把它拿掉。

畫面：RollingUpdate 示意：Deployment 裡 2 個 v1 Pod；多起一個 v2，Ready 後加進 Service；一個 v1 先從 endpoints 劃掉、標 preStop sleep 5，再結束；重複一次，最後剩 2 個 v2。

## 10　`b4_result`　02:42.1 – 03:12.3

開口 02:42.5・本段 30.1 秒・預估朗讀 28.9 秒

> B4 在第 30 秒換版。RollingUpdate 加 preStop，0 失敗。拿掉 preStop，失敗只有 89 個，但 20 個請求卡了 60 秒，成功 RPS 掉了兩成。Recreate 沒有 Pod 的時間只有 6 秒，使用者卻停了 61 秒。推論是舊連線卡住、要等 client 60 秒逾時，這次沒有抓封包證明。

畫面：B4 三條逐秒成功 RPS（0–120 秒），第 30 秒換版：RollingUpdate + preStop 持平、0 失敗；沒有 preStop 掉到 430、89 個失敗（refused 69、逾時 20）；Recreate 掉到 0，沒有 Ready Pod 只有第 36–41 秒，第 95 秒 100 個逾時後才恢復。條件：2 Pod、100 users、client 逾時 60 s。

## 11　`b4_budget`　03:12.3 – 03:36.0

開口 03:12.7・本段 23.7 秒・預估朗讀 22.6 秒

> 還有連線預算：換版當下有 replicas 加 maxSurge 個 Pod，每個 Pod 兩個 engine 各開滿 pool。pool 50 時，三個 Pod 要 300 條連線，超過上限 200。新 Pod 一直重啟，rollout 卡住，錯誤率卻是 0，只有看 rollout 狀態才會發現。

畫面：連線預算：(replicas + maxSurge) × workers × engine 數 × (pool_size + max_overflow) ≤ max_connections − 保留連線。pool 30：(2+1)×1×2×(30+0)=180 ≤ 200；pool 50：(2+1)×1×2×(50+0)=300 > 200（本專案 workers=1、max_overflow=0）。pool 50 時，PostgreSQL 的 200 格被兩個舊 Pod 填滿，第 3 個 Pod 拿不到連線、CrashLoopBackOff ↻3；旁邊舊 Pod 照常服務 508 RPS、0 失敗，第 92 秒 ProgressDeadlineExceeded。

## 12　`next`　03:36.0 – 03:49.1

開口 03:36.4・本段 13.1 秒・預估朗讀 11.8 秒

> 搬上 K8s 沒有改變瓶頸，加大單一 Pod 也買不到吞吐量。下一章開始加 Pod 的數量，看吞吐量能不能跟著成長。

畫面：左：一個 Pod 的 limit 從 1 核拉到 2 核，RPS 不動。右：Pod 從 1 個複製成 4 個。下方：第 4 章　加 Pod。
