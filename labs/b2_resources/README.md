# B2　CPU limit 加到 2 核，RPS 會跟著加嗎？

> 章節：[第 3 章　搬上 Kubernetes](../../course/03-kubernetes.md)　｜　上一個：[B1 第一次部署](../b1_first_deploy/)　｜　下一個：[B3 probes](../b3_probes/)　｜　互動實驗場：[做這一題](https://tylerastro.github.io/sync-async-k8s-path/play/#b2)

## 問題

CPU limit 從 0.5 核加到 1 核、再到 2 核，RPS 會跟著加嗎？sync 有 40 條 thread，吃得到第 2 核嗎？

## 怎麼跑

```bash
uv run python -m labkit run  b2_resources           # 12 輪 × 30 秒，每輪重新部署
uv run python -m labkit plot b2_resources
uv run python -m labkit run  b2_resources --smoke
```

手動換 limit、讀節流計數：

```bash
k() { kubectl --context orbstack "$@"; }
k apply -f labs/b2_resources/manifests/namespace.yaml
k apply -f labs/b2_resources/manifests/secret.yaml
k apply -f labs/b2_resources/manifests/db.yaml  && k -n loadtest rollout status deploy/db    # 先等 DB Ready
k apply -f labs/b2_resources/manifests/app.yaml && k -n loadtest rollout status deploy/app
k -n loadtest set resources deploy/app -c app --limits=cpu=2      # 改 limit 會觸發 rollout（Pod 重建）
k -n loadtest exec deploy/app -c app -- cat /sys/fs/cgroup/cpu.max   # "200000 100000" = 每 100ms 最多 200ms CPU
k -n loadtest exec deploy/app -c app -- cat /sys/fs/cgroup/cpu.stat  # 壓測前後各讀一次，相減
```

## 這一步的 YAML 新增什麼

```bash
diff -r labs/b1_first_deploy/manifests labs/b2_resources/manifests
```

| 新增 | 為什麼 |
| --- | --- |
| `secret.yaml`：`db-credentials` | 帳密不再以明文寫在 Deployment 裡，app 和 db 引用同一份 |
| `app.yaml`：`app-config` ConfigMap | pool、threadpool 這類旋鈕從 Deployment 拆出來；`env` 用 `configMapKeyRef` 讀 |
| `DATABASE_URL` 用 `$(POSTGRES_USER)` 代入 | 密碼只存在 Secret 一個地方 |
| `resources.requests` 與 `limits` 分開寫 | requests 是排程器保留的量（也是 C3 HPA 算使用率的分母），limits 是硬上限 |
| `db.yaml`：`envFrom: secretRef` | Secret 的每個 key 都變成 env |

改了 ConfigMap 卻沒生效：env 只在容器啟動時讀一次。`kubectl patch configmap` 之後，正在跑的 Pod 還拿著舊值，要 `kubectl rollout restart deploy/app`。labkit 每輪都重建 Pod，並從 Pod 裡 `printenv` 驗證旋鈕與 limits（每輪的 `k8s.json`）。

## 實驗設計

| | 設定 |
| --- | --- |
| 變因 | `resources.limits.cpu` 0.5 / 1 / 2 × `AsyncPostsUser` / `SyncPostsUser`；整組跑兩次，第 2 次倒序（12 輪） |
| 攻擊 | 200 users、`/{async,sync}/posts?delay_ms=50`、`FastHttpUser`、`constant(0)`；Locust 在 compose 的 locust 容器（cpuset 4-7），打 `app.loadtest.svc.cluster.local:8000` |
| 靶機 | 1 Pod、1 個 uvicorn worker、`requests.cpu` 500m、記憶體上限 256Mi、`DB_POOL_SIZE=50`、`THREADPOOL_SIZE=40` |
| 每輪 | 重新部署 DB 與 app（DB 是 emptyDir，等於重置）、2 秒內 spawn 完、跑 30 秒 |
| 節流 | 壓測前後各讀一次 app 容器的 `/sys/fs/cgroup/cpu.stat`，相減：被節流的週期 = `nr_throttled ÷ nr_periods`；實際用量 = `usage_usec ÷ 牆上時間` |

節流（throttling）：K8s 的 CPU limit 是 CFS 配額。每 100ms 一個週期，最多用 `limit × 100ms` 的 CPU 時間，用完就停到下一個週期。被節流的週期比例越高，process 越常「想跑卻被擋下」。

## 數據與圖

| limit | async RPS（兩次） | sync RPS（兩次） | async p95 | sync p95 | 被節流的週期 async / sync | 實際用掉的 CPU async / sync |
| --- | --- | --- | --- | --- | --- | --- |
| 0.5 核 | 310、304 | 210、186 | 740、760 ms | 1,100、1,200 ms | 96%、95% / 91%、97% | 0.46、0.47 / 0.47、0.47 核 |
| 1 核 | 542、495 | 403、388 | 430、500 ms | 570、600 ms | 0%、0% / 28%、24% | 0.77、0.77 / 0.84、0.83 核 |
| 2 核 | 506、526 | 374、388 | 530、440 ms | 650、600 ms | 0%、0% / 0%、0% | 0.78、0.79 / 0.85、0.84 核 |

（`results/*/locust_stats.csv`、`cgroup_cpu.csv`；全部 0 失敗；Locust CPU 全程 3–6%；2026-12-17。）

![CPU limit 掃描：0.5 → 1 核 RPS 幾乎翻倍，1 → 2 核沒有再漲；limit 0.5 時 9 成以上的週期被節流，limit 1 起 async 不再被節流](figures/cpu_limit_sweep.png)

## 結論

- 0.5 → 1 核：async 從 307 漲到 519 RPS（兩次平均），sync 從 198 到 395。limit 0.5 時 91–97% 的週期被節流，process 把配額用光後被迫停下；這時 CPU 就是瓶頸，給 CPU 就有用。
- 1 → 2 核：兩者都沒有再漲（async 519 → 516、sync 395 → 381）。async 在 1 核時已經 0% 節流，實際只用 0.77 核，多給的第 2 核用不到。
- sync 一樣吃不到第 2 核。40 條 thread 共用一個 GIL，同一時間只有一條在跑 Python 程式碼：limit 2 時實際用量 0.84–0.85 核，和 limit 1 一樣。limit 1 時 sync 有 24–28% 的週期被節流，但整輪累計只被停了 0.3–0.4 秒（多條 thread 偶爾同時在跑不持有 GIL 的 C 程式碼，瞬間超過 1 核），RPS 看不出影響。
- 單一 uvicorn worker 的 Pod，limit 給到 1 核就夠。要更多吞吐，得要更多 process（[C1](../c1_replicas/)）。從這個 lab 起，`app.yaml` 的 limit 是 1 核。

## 限制

- 兩次之間的變異：async limit 1 的兩次相差 47 RPS（542 vs 495），比 limit 1 → 2 的平均差距（3 RPS）大得多。「1 → 2 核沒有差別」的意思是差異落在重複量測的雜訊裡。
- 「實際用掉的 CPU」用 cgroup 前後兩次快照之間的牆上時間當分母，這段時間包含 Locust 容器啟動、spawn 和收尾，所以比 `docker stats` 的整輪平均（async limit 1 時 84–85%）低。
- K8s 的 Pod 不像 compose 用 cpuset 綁核心，靠的是 CFS 配額；Pod 的 thread 可能被排到 Locust 的核心 4-7 上。Locust CPU 全程 3–6%，這次沒有互搶的跡象，但隔離不如 compose 嚴格。
- 每輪 30 秒、每個設定兩次。
