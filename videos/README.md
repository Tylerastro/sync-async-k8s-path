# 影片解說

每一章一支 1920×1080、30 fps 的動畫影片，旁白由你自己錄。每支影片的資料夾裡有：

| 檔案 | 用途 | 誰產生 |
| --- | --- | --- |
| `script.toml` | **唯一的講稿來源**：每段的 id、旁白、畫面說明、最短秒數 | 人寫 |
| `data.py` | 從 `labs/*/results/` 讀出畫面上要用的數字 | 人寫 |
| `scene.js` | 動畫本身（畫面只由時間 t 決定） | 人寫 |
| `index.html` | 載入上面幾個檔案的外殼；用瀏覽器直接打開就能預覽 | 人寫 |
| `script.md` | 照著念的講稿，每段標起訖時間 | 產線 |
| `subtitles.srt`、`subtitles.vtt` | 字幕 | 產線 |
| `timeline.json`、`timeline.js` | 每段的起訖、旁白的起訖 | 產線 |
| `data.js` | `data.py` 的輸出 | 產線 |
| `chNN.mp4` | 成品（沒錄音時是無聲版，內嵌一條可開關的字幕軌） | 產線 |
| `audio/` | 你的錄音（不進版控） | 你 |

產線的程式在 [`videokit/`](../videokit/)。Python 依賴放在 `pyproject.toml` 的 `video` group，不會進靶機 image。

## 指令

全部在 repo 根目錄執行：

```bash
uv run --group video python -m videokit render ch01    # 數據 → 時間軸 → 講稿／字幕 → 逐格算圖 → videos/ch01/ch01.mp4
uv run --group video python -m videokit dub ch01       # 把 audio/ 裡的錄音合成進去（見下方「配音」）
uv run --group video python -m videokit prepare ch01   # 只更新 script.md、字幕、timeline、data.js，不算圖（幾秒鐘）
uv run --group video python -m videokit frames ch01 --mid          # 每段中間抽一張 PNG 到 .videobuild/ch01/frames/
uv run --group video python -m videokit frames ch01 --at 12 40.5   # 指定秒數
uv run --group video python -m videokit preview ch01 --from 60 --to 90   # 只算一小段，輸出到 .videobuild/
uv run --group video python -m videokit probe ch01     # 看成品規格（長度、解析度、編碼、大小）
```

第一次用之前要有系統的 Google Chrome（Playwright 用 `channel="chrome"` 開它，不另外下載瀏覽器）和 ffmpeg（`brew install ffmpeg`）。字型用 macOS 內建的 PingFang TC。

**CPU 鎖。** `render`、`dub`、`frames`、`preview` 會先拿 `.labruns/cpu.lock` 這把鎖，和壓測共用：算圖時 Chrome 與 ffmpeg 會吃滿 CPU，同時跑壓測的話數據會被污染。有人在跑壓測時，指令會印出「等 CPU 鎖」並等它放掉。被 Ctrl-C 中斷也會放鎖。

一支 4 分鐘的影片在 M 系列 Mac 上算圖約需數分鐘，主要花在 Chrome 截圖；`--workers` 可以調平行的分頁數（預設 4）。

**預覽。** 直接用瀏覽器打開 `videos/ch01/index.html`：下方有播放鍵與時間軸，空白鍵播放／暫停，方向鍵前後 1 秒（加 Shift 是 5 秒），網址加 `?t=95` 從第 95 秒開始，加 `?guides` 會標出字幕安全區。改了 `scene.js` 重新整理就看得到；改了 `script.toml` 或 `data.py` 要先跑 `prepare`。

## 配音

旁白由你錄，有兩種做法，挑一種就好（`audio/` 裡兩種同時存在時，指令會停下來請你移走一種）。

### 做法一：逐段錄（建議）

1. 打開 `videos/chNN/script.md`，每一段標題上的 `` `hook` ``、`` `sync_path` `` 就是段 id。
2. 每段錄成一個檔案，檔名就是段 id：`videos/chNN/audio/hook.wav`、`audio/sync_path.m4a`……（`.wav`、`.m4a`、`.mp3` 都可以）。
3. 跑 `uv run --group video python -m videokit dub chNN`。

產線會：裁掉每段錄音頭尾的靜音、把音量拉到一致（-16 LUFS）、依每段錄音的**實際長度**重新排時間軸（念得慢的段落畫面跟著變長，動畫也會跟著旁白走）、重新算圖、混音、更新 `script.md` 與字幕，輸出有聲的 `chNN.mp4`。

可以一段一段補：還沒錄的段落先用估算的長度並留白，指令會列出缺哪幾段。某一段念錯了，只要重錄那一個檔案、再跑一次 `dub`。

### 做法二：一次錄完整支

1. 先跑過 `render`，打開 `script.md`，照每段標的「開口」時間念（可以邊播無聲版 `chNN.mp4` 邊錄）。
2. 存成 `videos/chNN/audio/full.wav`（或 `.m4a`、`.mp3`）。
3. 跑同一條 `dub` 指令。

這條路徑**不重新算圖**：畫面與字幕維持原樣，只把整條錄音調好音量、補靜音或截到影片長度後合成進去，幾秒鐘就好。錄音比影片長超過 1 秒時會警告（超出的部分被截掉）；念的節奏跟不上畫面時，改用做法一。

### 錄音建議

- 安靜、不會迴響的房間（衣櫃、掛窗簾的房間比空曠的客廳好）。嘴巴離麥克風一個拳頭左右，偏一點角度避免噴麥。
- 手機錄音 App 或任何 USB 麥克風都可以；能選的話用 48 kHz、單聲道。
- 每段開頭和結尾留半秒空白沒關係，產線會自動裁掉；不要在段落中間停太久。
- 照 `script.md` 念，數字照畫面上的寫法念（「4,829」念「四千八百二十九」）。講稿要改，請改 `script.toml`，字幕才會跟著變。
- 語速參考：講稿估算是每秒約 4 個字，比平常說話稍慢。念得比較快或比較慢都可以，逐段錄時畫面會自己調整。

錄音放在 `audio/`，不進版控；處理過的中間檔在 `.videobuild/`，可以隨時刪掉。

## 改內容

- **改旁白或段落**：改 `script.toml`。`min_s` 是這段畫面至少要幾秒（動畫需要的時間）；實際長度是 `max(min_s, 0.4 + 估算朗讀秒數 + 0.8)`。新增或刪除段落時，`scene.js` 最後的 `scenes` 也要跟著改（每一段都必須屬於某個場景，順序一致，否則頁面會直接報錯）。
- **改數字**：數字一律從 `data.py` 讀 `labs/*/results/`，不在 `scene.js` 裡寫死。重跑 lab 之後再 `render` 就會換成新數字；旁白裡念到的數字要自己改 `script.toml`。
- **改畫面**：改 `scene.js`。畫面必須只由時間決定：不要用 `Date`、`performance.now()`、`Math.random()`；需要「看起來隨機」就用 `VK.hash(i)`。

## 做新的一章（第 3、4 章）

1. 開 `videos/chNN/`，複製一份 `index.html`（改 `<title>`）。
2. 寫 `script.toml`：`title` 加上 `[[segment]]`，每段 `id`（小寫英數與底線，會當錄音檔名）、`min_s`、`visual`、`text`。
3. 寫 `data.py`：定義 `build()`，回傳一個 pydantic `BaseModel`。用 `videokit.labdata` 的工具讀 lab：
   - `runs("b1_first_deploy")`：依 `experiment.py` 列出的 run id 回傳 `{run_id: RunResult}`（labkit 的 loader；缺任何一輪就停下）。
   - `mean_cpu(r, "app")`、`steady_cpu(r, "app")`（去掉前 5 秒與最後 2 秒，和 lab README 的「穩態」同定義）、`peak_mem(r, "app")`、`endpoint_row(r, "/healthz")`。
   - `r.summary`（RPS、p50、p95、失敗率）、`r.history`（每秒的時間序列）、`r.resources`（CPU／記憶體取樣）、`r.run`（users、app 設定、環境變數）、`r.dir`（原始檔資料夾，例如 `locust_failures.csv`）。
   - K8s 的 lab 用 `labkit.k8s_results.load_k8s(r)` 讀 Pod、Deployment、cgroup、事件等檔案（`per_second(r)` 給對齊 Locust t=0 的逐秒成功／失敗數）；labkit 沒讀的檔案（例如 `manifests.yaml`、`locust_failures.csv`）直接在 `data.py` 讀 `r.dir` 底下的檔案。寫法見 `videos/ch03/data.py`。
4. 寫 `scene.js`：`VK.start({ scenes: [{ segs: ['段id', ...], draw: s => {...} }, ...] })`。`draw` 裡：
   - `s.t` 是場景內的秒數；`s.seg('段id')` 給這段的本地時間 `t`、進度 `u`，以及 `at(f)`（旁白講到第 f 比例時的本地秒數，配音後跟著旁白走）。
   - 畫圖：`VK.text / box / circle / line / arrow / chip / header / conditions / meter / lineChart`；緩動：`VK.ramp(t, a, b)`。
   - 機制動畫：`VK.simulate({ resources, users, horizon })` 是決定性的排隊模擬（借 thread、借連線、排隊），`Flow.draw` 畫出 client → threadpool／event loop → 連線池 → PostgreSQL 的圖。
   - K8s 元件在 `videokit/web/k8s.js`（`index.html` 要在 `flow.js` 之後載入它），全部是「給位置與狀態就畫」的純函式，回傳錨點 `{ l, r, cx, cy, … }` 讓連線接上去：
     - `K8s.pod(x, y, { w, h, name, state, rev, restarts, probes, meter, note })`：`state` 是 `ready`／`notready`／`starting`／`terminating`／`crash`；`rev: 'v1'|'v2'` 標版本；`restarts` 顯示 ↻N；`probes: { ready, live }` 在下方畫兩顆燈；`meter: { u, label }` 畫一條量表。
     - `K8s.service(x, y, { w, name, endpoints: [{ label, on }] })`：`on: false` 的 endpoint 會被劃掉。底色不透明，所以「先畫一次拿錨點 → 畫連線 → 再畫一次」就能蓋住穿過的線。
     - `K8s.deployment(x, y, w, h, { name, replicas, strategy })`、`K8s.store(x, y, w, h, { name, sub, slots: { used, total, per, cols } })`（PostgreSQL／PgBouncer 與連線格）、`K8s.users(x, y0, y1, n)`、`K8s.hpa(x, y, { current, desired, cpu })`。
     - `K8s.podLayout(n, area, { w, h, gap })`：n 個 Pod 在區域內排好（加 Pod 的動畫用）；`K8s.conn(points, t, { T, phase, … })`：一條固定連到某個 Pod 的連線，上面有請求與回應點；`K8s.refused(points, t, …)`：新連線被拒、終點打 ×。
     - 第 3 章 `videos/ch03/scene.js` 用到了上面每一個元件，可以當範例。
   - 色票：`VK.C.sync`（橘）、`VK.C.async`（藍），與 `labkit/style.py` 一致。字幕安全區是 y ≥ 880，不要放東西；條件（users、delay、pool…）用 `VK.conditions([...])` 放在右上角。
5. `prepare` → 用瀏覽器預覽 → `frames --mid` 抽格檢查 → `render`。

## 規格

- 1920×1080、30 fps、H.264（libx264 `-crf 20 -tune animation`）、yuv420p、BT.709、`+faststart`，目標單檔小於 15 MB。
- 有錄音時：AAC 128 kbps、48 kHz、單聲道，響度 -16 LUFS。
- 內嵌一條 `mov_text` 字幕軌（QuickTime、VLC 可開關）；另有 `.srt`、`.vtt` 給網頁播放器或剪輯軟體。
- 同一份輸入產生同樣的畫格：畫面只由時間決定，算圖用固定的視窗大小與 Chrome 參數，x264 用固定的 thread 數。換了機器或字型版本，像素可能略有不同。
