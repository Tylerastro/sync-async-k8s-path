# 第 5 章　接下來：觀測、雲端

> 這一章沒有影片，也沒有數據。下面列的每一項都**尚未實作、沒有實測**，是這個專案接下來的路線圖。

## 這一章要回答的問題

前四章做完，你會量出單一實例的上限、知道瓶頸換到哪裡、能把服務水平擴展到多個 Pod。但一路上有不少結論是「推論」而不是「量到的」，因為這個專案目前只有兩個資料來源：Locust 從外面看到的延遲與 RPS，和 `docker stats`／Kubernetes 每隔幾秒取樣的 CPU 與記憶體。

這兩個來源看得到「服務變慢了」，看不到「慢在哪裡」：請求在連線池前等了多久、在 event loop 上排了多久、ORM 轉換花了多少。這一章列出兩條路線：

- **D：觀測**，把前面的推論變成量測。
- **E：上雲端**，把本機 OrbStack 上的結論拿到真的雲端環境驗證，並算成本。

每一項都標出它要回答前面哪一章留下的問題。

## 前面留下、還沒有答案的問題

| 問題 | 出處 | 目前知道的 | 缺什麼 |
| --- | --- | --- | --- |
| 50 併發時 sync 比 async 快（312 vs 264 RPS），兩邊 CPU 都沒滿 | [第 1 章](01-sync-vs-async.md)、A4 | async 每個請求多花的時間不在 CPU 平均值上 | event loop lag、每個請求各階段的耗時 |
| A7 的 async ORM CPU 只有 69%，延遲卻是 raw 的兩倍多 | [第 2 章](02-async-limits.md)、A7 | 推論是在等 event loop 有空 | event loop lag |
| 連線池是否真的被借光 | 第 2 章、A5 | 用 pool ÷ RPS 反推每條連線被佔多久 | 借出中的連線數、等待中的請求數 |
| A8 sync 的容器為什麼消失 | 第 2 章、A8 | 記憶體貼著 256 MiB 上限 | 容器的 exit code、`OOMKilled` 狀態、重啟紀錄 |
| A8 async 的 631 個 HTTP 500 是什麼 | 第 2 章、A8 | p95 停在 31 秒，和連線池 30 秒的等待逾時吻合 | 靶機的錯誤 log |

## D：觀測

### D1　Prometheus ＋ Grafana

在叢集裡裝 kube-prometheus-stack（Prometheus 收集指標、Grafana 畫儀表板），靶機加一個 `/metrics` 端點輸出請求數、延遲分布、錯誤數。

**要解決的問題**：前面所有數字都只從 Locust 這一側看。D1 讓伺服器自己報數字，和 Locust 對答案；取樣頻率也不再受限於 `docker stats` 的每 2 秒一次。第 0 章說「要同時看兩邊」，D1 是把這件事變成常駐的儀表板，而不是每次壓測才開。

### D2　看見內部：連線池、threadpool、event loop lag

在靶機裡輸出三組指標：

- 連線池：借出中的連線數、等待中的請求數、等待時間、逾時次數
- threadpool：使用中的 thread 數、排隊中的工作數
- event loop lag：一個排定的工作實際被執行時晚了多久

然後重跑 A4、A5、A7，把這些指標和 p95 放在同一條時間軸上。

**要解決的問題**：上面表格的前三列。第 1 章的 A4 異常、第 2 章「CPU 沒滿但在排隊」的推論、A5 的「池子被借光」，都要靠這一組指標從推論變成量測。

### D3　用自訂指標驅動 HPA

用 prometheus-adapter 把 RPS 或 in-flight 請求數提供給 Kubernetes，讓 HPA（Horizontal Pod Autoscaler，依指標自動增減 Pod 數）不只看 CPU。

**要解決的問題**：[第 4 章](04-scale-out.md)的 C3 會問「CPU 是對的擴展指標嗎？」並設計一個對照：連線池太小時，CPU 很低、p95 很高，HPA 不會動。D3 拿同樣的流量，比較以 CPU 和以 RPS／in-flight 擴展時的時間軸。

### D4　OpenTelemetry（選做）

用分散式追蹤記下單一請求的每一段：等連線池、執行查詢、ORM 轉換、序列化。

**要解決的問題**：第 2 章 A7 的「延遲從 122 ms 變成 260 ms，多出來的花在哪」。D2 給的是整體的分布，D4 可以拆開單一請求。

## E：上雲端（GCP）

E 階段會建立雲端資源、產生費用。repo 只提供腳本與操作手冊，**指令由人執行**。

### E1　GKE 部署

把靶機部署到 GKE，image 推到 Artifact Registry。本機用的 `imagePullPolicy: Never`（直接用本機的 image）在雲端不能再用。

**要解決的問題**：第 3 章 B1 量的是本機 OrbStack 上的單一 Pod。E1 在雲端量同一個單 Pod 的基準，看本機的結論能不能直接搬過去。

### E2　Cloud SQL

把叢集內的 PostgreSQL 換成託管的 Cloud SQL，比較兩者的延遲與吞吐量，並確認託管服務的連線上限。

**要解決的問題**：第 2 章的連線池天花板與第 4 章 C2 的連線預算。託管資料庫的 `max_connections` 由機型決定，連線預算要重算。

### E3　Cluster Autoscaler

當 Pod 多到節點排不下時，Cluster Autoscaler 會加開節點。量從 Pod 排不下到新節點可用、Pod 開始接流量，各花多久。

**要解決的問題**：第 4 章 C3 量的是「節點資源足夠時，新 Pod 多久能用」。在雲端，HPA 想加的 Pod 可能還要等一台新機器開起來，E3 量這一段。

### E4　成本

算出每 1,000 RPS 的成本，比較不同的擴展方式（更大的 Pod、更多 Pod、不同的節點機型）。

**要解決的問題**：前面所有章節都在問「能不能撐住」，E4 問「撐住要花多少錢」。

## 路線圖總覽

| 項目 | 內容 | 回答哪一章的問題 | 狀態 |
| --- | --- | --- | --- |
| D1 | Prometheus ＋ Grafana、`/metrics` | 第 0 章：伺服器端的量測 | 未實作 |
| D2 | 連線池、threadpool、event loop lag 指標 | 第 1 章 A4、第 2 章 A5／A7 的推論 | 未實作 |
| D3 | 自訂指標 HPA | 第 4 章 C3：CPU 是不是對的指標 | 未實作 |
| D4 | OpenTelemetry 追蹤（選做） | 第 2 章 A7：延遲拆解 | 未實作 |
| E1 | GKE ＋ Artifact Registry | 第 3 章 B1：本機結論能否搬到雲端 | 未實作 |
| E2 | Cloud SQL | 第 2 章、第 4 章 C2：連線預算 | 未實作 |
| E3 | Cluster Autoscaler | 第 4 章 C3：節點層的擴展時間 | 未實作 |
| E4 | 每 1,000 RPS 的成本 | 全部：撐住的代價 | 未實作 |

## 帶回你的系統

這一章沒有數據，但有一件現在就能做的事：把上面「缺什麼」那一欄當成你自己服務的檢查表。

- 你的服務有沒有輸出連線池的借出數與等待數？
- 有沒有 event loop lag（async 服務）或 threadpool 使用量（sync 服務）？
- 容器被終止時，你查得到 exit code 和 `OOMKilled` 嗎？
- 錯誤 log 有沒有保留到能對應壓測或事故的時間點？

只要有一項答「沒有」，遇到問題時你就會和這個專案一樣，只能從外面推論。

## 自我檢核

1. 第 2 章用「pool ÷ RPS」反推每條連線被佔 65 ms。D2 的哪一個指標能直接驗證這個推論？

   <details><summary>答案</summary>

   連線池借出中的連線數。如果它長時間等於池子大小、同時有請求在等待，池子就是滿的；借出數 ÷ RPS 就是直接量到的平均佔用時間。

   </details>

2. 為什麼 E 階段的指令由人執行，而不是寫成腳本自動跑？

   <details><summary>答案</summary>

   E 階段會建立雲端資源並產生費用，刪錯或忘了刪都有實際成本。腳本可以準備好，但建立與刪除要由人確認後執行。

   </details>

3. D3 要比較 CPU 和 RPS／in-flight 兩種擴展指標。根據第 2 章，連線池太小時 CPU 指標會出什麼問題？

   <details><summary>答案</summary>

   連線池不夠時請求在等連線，CPU 很低（A5 pool 10 只有 37–42%），p95 卻很高。用 CPU 當擴展指標，HPA 會認為服務很閒而不加 Pod。而且就算加了 Pod，每個 Pod 的池子乘上 Pod 數也會碰到資料庫的連線上限，加 Pod 不一定能解決。

   </details>

## 下一步

回到 [第 0 章](00-measure.md) 從頭讀，或查 [參考資料](reference.md)。
