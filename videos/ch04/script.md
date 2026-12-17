# 第 4 章　水平擴展：加 Pod 之後瓶頸去了哪　講稿

> 由 `script.toml` 產生，不要手改；改講稿請改 `script.toml` 後重跑 `uv run --group video python -m videokit render ch04`。

- 全長 **03:58.6**，13 段；時間軸來源：依字數估算（每秒約 4 字，含標點停頓）。
- 逐段錄音：每段存成 `audio/<段id>.(wav|m4a|mp3)`，例如 `audio/hook.wav`，再跑 `uv run --group video python -m videokit dub ch04`：每段長度會依錄音調整、重新算圖。
- 一次錄完整支：照下表的時間點念，存成 `audio/full.(wav|m4a|mp3)`，跑同一條 `dub` 指令，直接合成、不重算。
- 起訖是這段畫面在影片裡的時間；「開口」是旁白開始的時間點。

## 01　`hook`　00:00.0 – 00:10.8

開口 00:00.4・本段 10.8 秒・預估朗讀 9.6 秒

> 第 3 章確認了：單一 Pod 加大 limit 沒用，要更多 process。這一章就來加 Pod，看瓶頸跑去哪。

畫面：第 3 章結論「limit 1 → 2 核，RPS 519 → 516」的單一 Pod；旁邊複製出第 2、3、4 個 Pod，標題：加 Pod。

## 02　`c1`　00:10.8 – 00:30.4

開口 00:11.2・本段 19.6 秒・預估朗讀 18.4 秒

> C1 每個 Pod 一個 worker、一顆核心，users 跟著 Pod 數等比例加。1 個 Pod 517 RPS，4 個 Pod 1,952，是理想線性的 94%；資料庫跟攻擊端都還很閒。

畫面：C1：x = Pod 數 1–4，RPS 長條（兩次平均）517、1,010、1,485、1,952，旁邊虛線是理想線性（517 × N）；4 個 Pod 標 94%。下方列出 PostgreSQL CPU 8–9% → 32–33%、Locust 6% → 22–23%。條件：每個 Pod 100 users、delay_ms=20、pool 20、1 worker、limit 1 核。

## 03　`workers`　00:30.4 – 00:49.2

開口 00:30.8・本段 18.8 秒・預估朗讀 17.6 秒

> 回到第 2 章最後的問題：開 uvicorn --workers 4 不就好了？同樣是 4 個 process，吞吐量一樣：1,913 對 1,952，差距比同一個設定重跑一次還小。

畫面：左：1 個 Pod 裡 4 個 worker（limit 4 核）；右：4 個 Pod 各 1 個 worker。兩根 RPS 長條：1,913 對 1,952；下方小字：1 Pod × 4 workers 兩次是 1,974 與 1,853。

## 04　`stuck`　00:49.2 – 01:11.1

開口 00:49.6・本段 21.9 秒・預估朗讀 20.7 秒

> 差別在 K8s 只看得到 Pod。兩個 worker 在同一個 Pod 裡一起卡住，readiness 只能把整個 Pod 拿掉，58% 的時間沒有 Ready 的 Pod。拆成兩個 Pod，一個被拿掉時另一個常常還在，只有 16%。

畫面：示意動畫。左：Service → 1 個 Pod（2 個 worker 都卡住）→ Pod NotReady、endpoints 被劃掉、新連線被打 ×；早就建立的 keep-alive 連線仍連在卡住的 Pod 上。右：Service → 2 個 Pod，一個卡住 NotReady（舊連線還在它身上），新連線落到另一個 Ready 的 Pod。下方：沒有 Ready Pod 的時間 58% 對 16%，/healthz 成功 4/85 對 133/156。條件：20 users 打 sync-sleep（另加 1 個 /healthz 探針）、150 秒。

## 05　`budget`　01:11.1 – 01:28.7

開口 01:11.5・本段 17.6 秒・預估朗讀 16.4 秒

> Pod 一多，先撞到的是連線預算：每個 Pod 兩個 engine 各開滿 pool。4 個 Pod、pool 30 要 240 條，PostgreSQL 只給 200，第 4 個 Pod 一直起不來，錯誤卻是 0。

畫面：4 個 Pod 同時啟動、各要 60 條連線，PostgreSQL 的 200 格被前 3 個 Pod 填到 180；第 4 個 Pod too many clients、CrashLoopBackOff。公式：4 × 1 × 2 × (30 + 0) = 240 > 200。右邊：3 / 4 Ready、0 失敗、1,539 RPS。

## 06　`bouncer_short`　01:28.7 – 01:45.2

開口 01:29.1・本段 16.5 秒・預估朗讀 15.3 秒

> PgBouncer 夾在 app 跟資料庫中間，交易進行中才借一條真的連線。交易很短時，吞吐量幾乎一樣，PostgreSQL 看到的連線從 160 條降到 20 條。

畫面：示意動畫：4 個 Pod 的 160 條 client 連線接到 PgBouncer，PgBouncer 到 PostgreSQL 只有 20 條 server 連線；交易很短，一條 server 連線輪流服務很多 client。數字：直連 2,366 RPS、PG 160 條；PgBouncer 2,341 RPS、PG 20 條。條件：4 Pod、400 users、delay_ms=0。

## 07　`bouncer_held`　01:45.2 – 02:05.9

開口 01:45.6・本段 20.7 秒・預估朗讀 19.4 秒

> 但每個交易真的佔住連線 100 毫秒時，20 條一秒最多做 200 個交易，實測只剩 187 RPS，直連是 712。要幾條連線，等於 RPS 乘上佔用時間，PgBouncer 改變不了。

畫面：同一張圖，交易變長：每條 server 連線被佔住 100 ms，client 在 PgBouncer 裡排隊。算式：20 條 ÷ 0.1 秒 = 每秒最多 200 個交易；實測 187 RPS、p95 2.3–2.4 s。對照：直連 712、PgBouncer server 80 條 728。

## 08　`c3_setup`　02:05.9 – 02:19.5

開口 02:06.3・本段 13.6 秒・預估朗讀 12.4 秒

> 最後用 A8 那種階梯流量，每 90 秒加一階，一路加到 3,000 users，比三種設定：固定 1 個 Pod、HPA、固定 4 個 Pod。

畫面：C3 時間軸座標出現：users 階梯 10 → 100 → 1,000 → 2,000 → 3,000，每階 90 秒；三個設定的圖例：固定 1 Pod、HPA（目標 CPU 60%、最多 4 個）、固定 4 Pod。條件：wait 1–3 s、pool 50、PgBouncer server 150。

## 09　`c3_result`　02:19.5 – 02:40.2

開口 02:19.9・本段 20.7 秒・預估朗讀 19.6 秒

> 到了 3,000 users，1 個 Pod 只有 302 RPS，p95 16 秒；HPA 637 RPS，p95 13 秒；固定 4 個 Pod 1,439 RPS，p95 150 毫秒，0 失敗。

畫面：三條逐秒成功 RPS 依時間畫出，下方是 Ready 的 Pod 數；3,000 users 那一階標出：1 Pod 302 RPS、p95 16 s；HPA 637、13 s；4 Pod 1,439、150 ms、0 失敗。

## 10　`c3_conn`　02:40.2 – 03:03.9

開口 02:40.6・本段 23.7 秒・預估朗讀 22.5 秒

> HPA 明明有擴，新 Pod 2 秒就 Ready，卻幾乎沒分到流量。Service 只在建立連線時挑 Pod，已經連上的 keep-alive 連線不會搬家。另外重現一次：1,000 個 users 時加第 2 個 Pod，1,000 條連線全留在舊 Pod，新 Pod 0 條。

畫面：示意動畫。1 個舊 Pod 身上掛滿 keep-alive 連線；HPA 加出第 2 個 Pod，2 秒就 Ready，但既有連線沒有一條搬過去（CPU 量表接近 0）；之後只有新建立的連線落到新 Pod。右側：conn_probe 重現（1,000 users、t 80–90 s，compose 與叢集內兩個攻擊位置）舊 Pod 1,000 條、新 Pod 0 條。下方時間軸（C3 hpa 那輪實測）：建立 255 s、Ready 257 s、CPU > 10% 273 s。

## 11　`c3_avg`　03:03.9 – 03:31.8

開口 03:04.3・本段 27.9 秒・預估朗讀 26.7 秒

> 2,000 users 那一階，舊 Pod 86%、新 Pod 41%。平均被拉低，HPA 看到的是 51% 到 58%，看不出舊的那個已經滿了。更早一點它看到 67%、68%，已經超過容忍度，也沒有再擴，原因還沒查明。

畫面：2,000 users 那一階後半段：兩個 Pod 的 CPU 量表 86% 與 41%；HPA 看到的平均 51–58%，目標線 60%，標「看不出舊 Pod 已滿」。另標：已有 2 個 Pod 時 HPA 看到 67%、68%，超過目標 × 1.1，卻沒有擴（原因未查明）。下方：兩個 Pod 的 CPU 與 HPA 看到的值的時間序列。

## 12　`attacker`　03:31.8 – 03:44.5

開口 03:32.2・本段 12.7 秒・預估朗讀 11.5 秒

> 順帶一提，第一次跑時，1 個 Pod 跟 4 個 Pod 一樣快，問題出在 Locust 那一端。就像第 0 章說的：先檢查攻擊端。

畫面：Locust 方塊：第一次跑時 1 Pod 和 4 Pod 的 RPS 一樣高；放大鏡指向攻擊端：DNS、本機 port。回扣第 0 章「先檢查攻擊端」。

## 13　`ending`　03:44.5 – 03:58.6

開口 03:44.9・本段 14.1 秒・預估朗讀 12.9 秒

> 整門課都是同一個順序：先量，再判斷瓶頸在哪，最後才選旋鈕。還沒量的，像連線池內部、event loop lag，留到第 5 章。

畫面：三步驟依序亮起：先量（Locust、docker stats、kubectl）→ 判斷瓶頸（攻擊端、CPU、連線池、連線預算、負載平衡）→ 決定旋鈕（process 數、pool、PgBouncer、minReplicas）。下方：第 5 章　還沒量的：連線池內部、event loop lag、雲端環境。
