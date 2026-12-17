"""K8s 模式（B、C 系列）：把 lab 的 manifests/ 依每輪的旋鈕改寫 → 部署到 OrbStack K8s → 壓測期間記錄叢集狀態。

和 compose 模式共用的部分：Locust 仍然是 compose 的 locust 服務（cpuset 4-7，`compose run --no-deps`），
只是 --host 改打 K8s Service 的叢集 DNS；資源採樣仍然是 `docker stats`（OrbStack 的 K8s 用 docker
當 runtime，Pod 的容器就是 docker 容器，名稱 k8s_<container>_<pod>_<ns>_…）。

K8s 模式多記的東西（每輪的 results/<run>/）：
    manifests.yaml     這一輪實際 apply 的完整 YAML（旋鈕已經代入）
    k8s.json           部署後驗證到的狀態：每個 Pod 的 env、limits、node、部署耗時
    pods.csv           每秒一列 × 每個 app Pod：phase、ready、restarts、等待原因、是否正在終止
    deploy.csv         每秒一列：Deployment 的 replicas / ready / updated、HPA 的 desired / current / CPU%
    pg_conns.csv       約每 2 秒：PG 的 client 連線數（total / active / idle）
    cgroup_cpu.csv     壓測開始與結束時每個 app Pod 的 cgroup cpu.stat（throttling 比例從這裡算）
    actions.csv        壓測中途執行的 kubectl 動作（B4 的 rollout、…）與實際時間
    events.csv         namespace 內的 K8s events（排程、拉 image、probe 失敗、OOM…）
    app_logs.txt       所有 app Pod 的 log（含重啟前那一次 --previous）
    pod_lifecycle.csv  每個 app Pod 的建立 → 排程 → 容器啟動 → Ready 時間點

所有時間欄位都有 ts（epoch 秒）—— 畫圖時用 Locust stats_history 的 Timestamp 對齊。
所有 kubectl 指令都帶 --context orbstack（鐵則：只操作本機叢集）。
"""

from __future__ import annotations

import copy
import csv
import json
import subprocess
import sys
import threading
import time
from dataclasses import asdict, dataclass, field, fields
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml

from labkit.spec import K8sAction, Run

CONTEXT = "orbstack"
NAMESPACE = "loadtest"
APP_URL = f"http://app.{NAMESPACE}.svc.cluster.local:8000"
APP_DEPLOYMENT = "app"
APP_CONTAINER = "app"
UVICORN_ARGS = ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]

SMOKE_DURATION_S = 20
SMOKE_ACTION_AT_S = 6.0


def kubectl(*args: str, ns: bool = True) -> list[str]:
    base = ["kubectl", "--context", CONTEXT]
    if ns:
        base += ["-n", NAMESPACE]
    return base + list(args)


def _run(cmd: list[str], *, check: bool = True, timeout: float = 60, input_text: str | None = None, quiet=False):
    if not quiet:
        print(f"  $ {' '.join(cmd)}", flush=True)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=check, input=input_text)


def _q(cmd: list[str], timeout: float = 20) -> str | None:
    """唯讀查詢：失敗回 None，不丟例外（背景執行緒用）。"""
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except (subprocess.SubprocessError, OSError):
        return None
    return out.stdout if out.returncode == 0 else None


def _parse_ts(text: str | None) -> float | None:
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


# ============================================================ manifests 改寫


def load_manifests(lab_dir: Path, sub: str, exclude: list[str]) -> list[dict]:
    mdir = lab_dir / sub
    if not mdir.is_dir():
        raise FileNotFoundError(f"{mdir} 不存在")
    docs: list[dict] = []
    for path in sorted(mdir.glob("*.yaml")):
        if path.name in exclude:
            continue
        docs += [d for d in yaml.safe_load_all(path.read_text(encoding="utf-8")) if d]
    return docs


def _find(docs: list[dict], kind: str, name: str) -> dict | None:
    return next((d for d in docs if d.get("kind") == kind and d["metadata"]["name"] == name), None)


def _app_container(deploy: dict) -> dict:
    for c in deploy["spec"]["template"]["spec"]["containers"]:
        if c["name"] == APP_CONTAINER:
            return c
    raise ValueError(f"Deployment {APP_DEPLOYMENT} 沒有名為 {APP_CONTAINER} 的容器")


def _set_env(container: dict, docs: list[dict], key: str, value: str) -> str:
    """把 key=value 設到「這個 env 實際的來源」：直接值 → ConfigMap keyRef → envFrom ConfigMap → 新增一筆 env。

    回傳寫到哪裡（記進 k8s.json）。B2 起旋鈕放在 ConfigMap，runner 改的是 ConfigMap，不是繞過它。
    """
    for e in container.get("env", []):
        if e["name"] != key:
            continue
        ref = (e.get("valueFrom") or {}).get("configMapKeyRef")
        if ref:
            cm = _find(docs, "ConfigMap", ref["name"])
            if cm is None:
                raise ValueError(f"env {key} 引用的 ConfigMap {ref['name']} 不在 manifests 裡")
            cm.setdefault("data", {})[ref["key"]] = value
            return f"ConfigMap/{ref['name']}.{ref['key']}"
        if "valueFrom" in e:
            raise ValueError(f"env {key} 來自 {list(e['valueFrom'])}，runner 不知道怎麼改")
        e["value"] = value
        return "env"
    for src in container.get("envFrom", []):
        ref = src.get("configMapRef")
        if ref:
            cm = _find(docs, "ConfigMap", ref["name"])
            if cm is not None and key in (cm.get("data") or {}):
                cm["data"][key] = value
                return f"ConfigMap/{ref['name']}.{key}（envFrom）"
    container.setdefault("env", []).append({"name": key, "value": value})
    return "env（新增）"


def render(base: list[dict], run: Run) -> tuple[list[dict], dict[str, str]]:
    """依 run.app（pool、threadpool）與 run.k8s（replicas、limits、probe、策略…）改寫 app Deployment。"""
    k = run.k8s
    assert k is not None
    docs = copy.deepcopy(base)
    deploy = _find(docs, "Deployment", APP_DEPLOYMENT)
    if deploy is None:
        raise ValueError(f"manifests 裡沒有 Deployment/{APP_DEPLOYMENT}")
    c = _app_container(deploy)
    where: dict[str, str] = {}
    for key, value in {**run.app.env(), **k.env}.items():
        where[key] = _set_env(c, docs, key, value)

    for name, envs in k.deploy_env.items():
        other = _find(docs, "Deployment", name)
        if other is None:
            raise ValueError(f"deploy_env 指定的 Deployment/{name} 不在 manifests 裡（被 exclude 了？）")
        oc = other["spec"]["template"]["spec"]["containers"][0]
        for key, value in envs.items():
            where[f"{name}.{key}"] = _set_env(oc, docs, key, value)
    if k.replicas is not None:
        deploy["spec"]["replicas"] = k.replicas
    if k.workers != 1:
        c["args"] = UVICORN_ARGS + ["--workers", str(k.workers)]
        c.pop("command", None)
    res = c.setdefault("resources", {})
    if k.cpu_limit is not None:
        res.setdefault("limits", {})["cpu"] = k.cpu_limit
    if k.cpu_request is not None:
        res.setdefault("requests", {})["cpu"] = k.cpu_request
    if k.memory_limit is not None:
        res.setdefault("limits", {})["memory"] = k.memory_limit
    if not k.liveness:
        c.pop("livenessProbe", None)
    if k.strategy is not None:
        strat: dict[str, Any] = {"type": k.strategy}
        if k.strategy == "RollingUpdate":
            old = (deploy["spec"].get("strategy") or {}).get("rollingUpdate") or {"maxSurge": 1, "maxUnavailable": 0}
            strat["rollingUpdate"] = old
        deploy["spec"]["strategy"] = strat
    if k.pre_stop_sleep_s is not None:
        if k.pre_stop_sleep_s == 0:
            c.pop("lifecycle", None)
        else:
            c["lifecycle"] = {"preStop": {"exec": {"command": ["sleep", str(k.pre_stop_sleep_s)]}}}
    if k.db_max_connections is not None:
        db = _find(docs, "Deployment", "db")
        if db is None:
            raise ValueError("要改 max_connections，但 manifests 裡沒有 Deployment/db")
        pg = db["spec"]["template"]["spec"]["containers"][0]
        pg["args"] = ["postgres", "-c", f"max_connections={k.db_max_connections}"]
    return docs, where


def dump(docs: list[dict]) -> str:
    return yaml.safe_dump_all(docs, sort_keys=False, allow_unicode=True)


# ============================================================ 部署 / 拆除


def teardown(*, quiet: bool = False) -> None:
    """拆掉 namespace 裡所有 workload（Deployment、HPA），等 Pod 全部消失 —— K8s 版的 `compose down`。

    Service / ConfigMap / Secret 留著（下一輪 apply 會覆寫）；DB 用 emptyDir，Pod 一刪資料就重置。
    """
    if _q(kubectl("get", "namespace", NAMESPACE, ns=False)) is None:
        return
    _run(kubectl("delete", "deployment,hpa", "--all", "--wait=true", "--timeout=120s"), check=False, quiet=quiet,
         timeout=150)
    _run(kubectl("wait", "--for=delete", "pod", "--all", "--timeout=120s"), check=False, quiet=quiet, timeout=150)


def _apply(docs: list[dict]) -> None:
    if not docs:
        return
    _run(kubectl("apply", "-f", "-", ns=False), input_text=dump(docs), timeout=60)


def _rollout(name: str, timeout_s: int) -> float:
    t = time.monotonic()
    _run(kubectl("rollout", "status", f"deployment/{name}", f"--timeout={timeout_s}s"), timeout=timeout_s + 30)
    return time.monotonic() - t


def _pods_json(selector: str | None = None) -> list[dict]:
    args = ["get", "pods", "-o", "json"] + (["-l", selector] if selector else [])
    raw = _q(kubectl(*args))
    return json.loads(raw)["items"] if raw else []


def _is_ready(pod: dict) -> bool:
    return any(c["type"] == "Ready" and c["status"] == "True" for c in pod.get("status", {}).get("conditions", []))


def _exec_http_ok(pod: str, path: str) -> bool:
    code = (
        "import urllib.request,sys;"
        f"sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000{path}',timeout=3).status==200 else 1)"
    )
    try:
        out = subprocess.run(
            kubectl("exec", pod, "-c", APP_CONTAINER, "--", "python", "-c", code),
            capture_output=True, text=True, timeout=15,
        )
    except subprocess.TimeoutExpired:
        return False
    return out.returncode == 0


def _wait_pg_service(name: str, timeout_s: int) -> None:
    cmd = kubectl("exec", "deploy/db", "-c", "postgres", "--", "pg_isready", "-h", name, "-p", "5432", "-U", "app", "-d", "social")
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if _q(cmd, timeout=10) is not None:
            return
        time.sleep(1)
    raise RuntimeError(f"Service {name}:5432 在 {timeout_s}s 內一直連不上")


def _wait_service_endpoints(n: int, timeout_s: int) -> None:
    """等 Service app 的 EndpointSlice 列出 n 個 ready 的後端，再從叢集裡走 Service 打 /readyz 連續成功幾次。

    B1 第一次正式跑時，Locust 開打的第 1 秒有 7 個 Connection refused：Pod 自己已經在回 /readyz，
    但 Service 那條路還沒通。這裡把「從 Service 進得去」也納入開打前的檢查。
    """
    deadline = time.monotonic() + timeout_s
    sel = f"kubernetes.io/service-name={APP_DEPLOYMENT}"
    while time.monotonic() < deadline:
        raw = _q(kubectl("get", "endpointslices", "-l", sel, "-o", "json"))
        ready = 0
        if raw:
            for es in json.loads(raw)["items"]:
                ready += sum(1 for e in es.get("endpoints") or [] if (e.get("conditions") or {}).get("ready"))
        if ready >= n:
            break
        time.sleep(1)
    url = f"http://{APP_DEPLOYMENT}:8000/readyz"
    ok = 0
    while time.monotonic() < deadline and ok < 5:
        out = _q(kubectl("exec", "deploy/db", "-c", "postgres", "--", "wget", "-q", "-T", "3", "-O", "/dev/null", url))
        ok = ok + 1 if out is not None else 0
        time.sleep(0.5)
    time.sleep(2)  # 給 kube-proxy 一個同步週期


@dataclass
class PodCheck:
    pod: str
    node: str
    ready: bool
    serving: bool  # 從 Pod 內打 /readyz 成功
    env: dict[str, str]
    limits: dict[str, str]
    requests: dict[str, str]
    args: list[str]


@dataclass
class DeployReport:
    started_ts: float  # 開始部署的 wall clock：events.csv 裡比它早的是上一輪留下的
    apply_db_s: float
    apply_app_s: float
    pods: list[PodCheck]
    warnings: list[str] = field(default_factory=list)


def deploy(rendered: list[dict], run: Run, *, timeout_s: int = 180) -> DeployReport:
    """兩段式 apply：先 namespace / Secret / ConfigMap / DB（等它 Ready）→ 再 app Deployment 與 HPA。

    分兩段是為了不讓 app 在 DB 還沒好的時候啟動（lifespan 預熱 pool 會失敗 → 重啟），
    否則重啟次數會被算進 B3 的時間軸裡。
    """
    k = run.k8s
    assert k is not None
    started_ts = time.time()
    app_kinds = {("Deployment", APP_DEPLOYMENT), ("HorizontalPodAutoscaler", APP_DEPLOYMENT)}
    phase1 = [d for d in rendered if (d["kind"], d["metadata"]["name"]) not in app_kinds]
    phase2 = [d for d in rendered if (d["kind"], d["metadata"]["name"]) in app_kinds]
    ns_first = [d for d in phase1 if d["kind"] == "Namespace"]
    _apply(ns_first)
    _apply([d for d in phase1 if d["kind"] != "Namespace"])
    t = time.monotonic()
    for d in phase1:
        if d["kind"] == "Deployment":
            _rollout(d["metadata"]["name"], timeout_s)
    # Pod Ready ≠ Service 已經轉得過去：EndpointSlice 更新、kube-proxy 改規則要時間（實測過 app 在這幾秒內
    # 連 db:5432 被拒、重啟兩次）。所以再從 DB 的 Pod 裡，走 Service 名稱確認每個 5432 的 Service 都連得上。
    for d in phase1:
        if d["kind"] == "Service" and any(p.get("port") == 5432 for p in d["spec"].get("ports", [])):
            _wait_pg_service(d["metadata"]["name"], timeout_s)
    apply_db_s = time.monotonic() - t

    t = time.monotonic()
    _apply(phase2)
    warnings: list[str] = []
    want = k.replicas if k.replicas is not None else 1
    if k.wait_ready:
        _rollout(APP_DEPLOYMENT, timeout_s)
    else:
        # 刻意部署「起不全」的設定（C1 超過 max_connections）：等到至少一個 Pod Ready，再多看 settle_s 秒
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline and not any(_is_ready(p) for p in _pods_json(f"app={APP_DEPLOYMENT}")):
            time.sleep(2)
        time.sleep(k.settle_s)

    # 不論 manifests 有沒有 readinessProbe（B1、B2 沒有），都從 Pod 內確認真的在回 /readyz
    pods = [p for p in _pods_json(f"app={APP_DEPLOYMENT}") if not p["metadata"].get("deletionTimestamp")]
    checks: list[PodCheck] = []
    for p in pods:
        name = p["metadata"]["name"]
        ready = _is_ready(p)
        serving = False
        if ready:
            for _ in range(30):
                if _exec_http_ok(name, "/readyz"):
                    serving = True
                    break
                time.sleep(1)
        env: dict[str, str] = {}
        if serving:
            keys = list({**run.app.env(), **k.env})
            out = _q(kubectl("exec", name, "-c", APP_CONTAINER, "--", "printenv", *keys))
            if out is not None:
                env = dict(zip(keys, out.splitlines()))
        c = next(c for c in p["spec"]["containers"] if c["name"] == APP_CONTAINER)
        res = c.get("resources", {})
        checks.append(
            PodCheck(
                pod=name,
                node=p["spec"].get("nodeName", ""),
                ready=ready,
                serving=serving,
                env=env,
                limits=res.get("limits", {}),
                requests=res.get("requests", {}),
                args=c.get("args", []) or c.get("command", []),
            )
        )
    _wait_service_endpoints(sum(c.serving for c in checks), timeout_s)
    apply_app_s = time.monotonic() - t

    serving = [c for c in checks if c.serving]
    if k.wait_ready and len(serving) != want:
        raise RuntimeError(f"預期 {want} 個 app Pod 在服務，實際 {len(serving)} 個（{[c.pod for c in checks]}）")
    for c in serving:
        for key, value in {**run.app.env(), **k.env}.items():
            if "$(" in value:  # $(VAR) 由 kubelet 代入，容器裡看到的是代入後的值
                continue
            if c.env.get(key) != value:
                raise RuntimeError(f"{c.pod} 的 {key}={c.env.get(key)!r}，預期 {value!r} —— 旋鈕沒生效")
    if not k.wait_ready:
        warnings.append(f"刻意不等全部 Ready：{len(serving)}/{want} 個 Pod 在服務")
    return DeployReport(started_ts=started_ts, apply_db_s=apply_db_s, apply_app_s=apply_app_s, pods=checks, warnings=warnings)


# ============================================================ 壓測期間的背景記錄


@dataclass
class PodSample:
    t_s: float
    ts: float
    pod: str
    phase: str
    ready: int
    restarts: int
    reason: str  # 容器 waiting / terminated 的原因（CrashLoopBackOff、Error、OOMKilled…）
    deleting: int
    revision: str  # pod-template-hash：分辨新舊版本（B4）
    last_exit_code: str  # 上一次容器結束的 exit code（137 = SIGKILL，OOMKilled 也是 137）；沒有就空白
    last_reason: str  # 上一次容器結束的原因（OOMKilled、Error、Completed…）


@dataclass
class DeploySample:
    t_s: float
    ts: float
    spec_replicas: int
    replicas: int
    ready: int
    updated: int
    available: int
    pods_total: int
    pods_ready: int
    restarts: int
    hpa_desired: float
    hpa_current: float
    hpa_cpu_pct: float  # HPA 看到的平均 CPU 使用率（% of requests）
    progressing: str  # Deployment 的 Progressing condition reason（NewReplicaSetAvailable、ProgressDeadlineExceeded…）


@dataclass
class PgSample:
    t_s: float
    ts: float
    total: float
    active: float
    idle: float
    idle_in_tx: float
    ok: int  # psql 失敗（例如 too many clients）時 0


@dataclass
class BouncerSample:
    t_s: float
    ts: float
    cl_active: float  # 正在用 server 連線的 client
    cl_waiting: float  # 在 PgBouncer 裡排隊、等 server 連線的 client
    sv_active: float  # 正在被用的 server 連線（PG 那邊的連線）
    sv_idle: float
    maxwait_s: float  # 排最久的那個 client 等了幾秒


@dataclass
class ActionRecord:
    t_s: float
    ts: float
    label: str
    command: str
    rc: int
    output: str


@dataclass
class Lifecycle:
    pod: str
    revision: str
    created_ts: float | None = None
    scheduled_ts: float | None = None
    started_ts: float | None = None  # 第一次 running.startedAt（重啟後的不算）
    ready_ts: float | None = None  # 第一次觀察到 Ready=True 的 condition 時間
    first_seen_ts: float | None = None
    last_seen_ts: float | None = None
    deleting_ts: float | None = None


def _write_csv(path: Path, rows: list, cls) -> None:
    names = [f.name for f in fields(cls)]
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(names)
        for r in rows:
            d = asdict(r)
            w.writerow([("" if d[n] is None else (f"{d[n]:.3f}" if isinstance(d[n], float) else d[n])) for n in names])


class ClusterWatcher:
    """背景執行緒：每秒一次 `kubectl get pods,deploy,hpa`，約每 2 秒查一次 PG 連線數，並依時間執行 actions。

    t0 = start() 的 monotonic 時間；ts 用 wall clock（和 Locust 的 Timestamp 對齊用）。
    """

    def __init__(self, actions: list[K8sAction], *, interval_s: float = 1.0, pg_every_s: float = 2.0) -> None:
        self.actions = sorted(actions, key=lambda a: a.at_s)
        self.interval_s = interval_s
        self.pg_every_s = pg_every_s
        self.pods: list[PodSample] = []
        self.deploys: list[DeploySample] = []
        self.pg: list[PgSample] = []
        self.bouncer: list[BouncerSample] = []
        self.done_actions: list[ActionRecord] = []
        self.lifecycle: dict[str, Lifecycle] = {}
        self.errors: list[str] = []
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._t0 = 0.0

    def start(self) -> "ClusterWatcher":
        self._t0 = time.monotonic()
        for target, name in ((self._loop_state, "k8s-state"), (self._loop_pg, "k8s-pg"), (self._loop_actions, "k8s-act")):
            t = threading.Thread(target=target, name=name, daemon=True)
            t.start()
            self._threads.append(t)
        return self

    def stop(self) -> None:
        self._stop.set()
        for t in self._threads:
            t.join(timeout=30)

    def _t(self) -> tuple[float, float]:
        return round(time.monotonic() - self._t0, 3), time.time()

    def _note(self, msg: str) -> None:
        if msg not in self.errors:
            self.errors.append(msg)

    # ---- Pod / Deployment / HPA ----
    def _loop_state(self) -> None:
        while not self._stop.is_set():
            tick = time.monotonic()
            raw = _q(kubectl("get", "pods,deployments,hpa", "-o", "json"), timeout=10)
            t_s, ts = self._t()
            if raw is None:
                self._note("kubectl get pods,deployments,hpa 失敗")
            else:
                self._ingest(json.loads(raw)["items"], t_s, ts)
            self._stop.wait(max(0.0, self.interval_s - (time.monotonic() - tick)))

    def _ingest(self, items: list[dict], t_s: float, ts: float) -> None:
        pods = [i for i in items if i["kind"] == "Pod" and i["metadata"].get("labels", {}).get("app") == APP_DEPLOYMENT]
        dep = next((i for i in items if i["kind"] == "Deployment" and i["metadata"]["name"] == APP_DEPLOYMENT), None)
        hpa = next((i for i in items if i["kind"] == "HorizontalPodAutoscaler"), None)
        total = ready = restarts = 0
        for p in pods:
            name = p["metadata"]["name"]
            st = p.get("status", {})
            cs = next((c for c in st.get("containerStatuses", []) if c["name"] == APP_CONTAINER), {})
            reason = ""
            state = cs.get("state", {})
            if "waiting" in state:
                reason = state["waiting"].get("reason", "")
            elif "terminated" in state:
                reason = state["terminated"].get("reason", "")
            last = (cs.get("lastState") or {}).get("terminated") or {}
            if not reason and last.get("reason") and cs.get("restartCount", 0):
                reason = f"last:{last.get('reason')}"
            is_ready = int(_is_ready(p))
            deleting = int(bool(p["metadata"].get("deletionTimestamp")))
            rev = p["metadata"].get("labels", {}).get("pod-template-hash", "")
            self.pods.append(
                PodSample(
                    t_s, ts, name, st.get("phase", ""), is_ready, int(cs.get("restartCount", 0)), reason, deleting, rev,
                    str(last.get("exitCode", "")), str(last.get("reason", "")),
                )
            )
            total += 1
            ready += is_ready
            restarts += int(cs.get("restartCount", 0))
            lc = self.lifecycle.setdefault(name, Lifecycle(pod=name, revision=rev))
            lc.first_seen_ts = lc.first_seen_ts or ts
            lc.last_seen_ts = ts
            lc.created_ts = lc.created_ts or _parse_ts(p["metadata"].get("creationTimestamp"))
            for cond in st.get("conditions", []):
                if cond["type"] == "PodScheduled" and cond["status"] == "True":
                    lc.scheduled_ts = lc.scheduled_ts or _parse_ts(cond.get("lastTransitionTime"))
                if cond["type"] == "Ready" and cond["status"] == "True" and lc.ready_ts is None:
                    lc.ready_ts = _parse_ts(cond.get("lastTransitionTime"))
            running = state.get("running") or {}
            if running and lc.started_ts is None and cs.get("restartCount", 0) == 0:
                lc.started_ts = _parse_ts(running.get("startedAt"))
            if deleting and lc.deleting_ts is None:
                lc.deleting_ts = ts
        nan = float("nan")
        ds = (dep or {}).get("status", {})
        hs = (hpa or {}).get("status", {})
        cpu = nan
        for m in hs.get("currentMetrics", []) or []:
            if m.get("type") == "Resource" and m["resource"]["name"] == "cpu":
                cpu = float(m["resource"]["current"].get("averageUtilization", nan))
        self.deploys.append(
            DeploySample(
                t_s,
                ts,
                spec_replicas=int((dep or {}).get("spec", {}).get("replicas", 0)),
                replicas=int(ds.get("replicas", 0)),
                ready=int(ds.get("readyReplicas", 0)),
                updated=int(ds.get("updatedReplicas", 0)),
                available=int(ds.get("availableReplicas", 0)),
                pods_total=total,
                pods_ready=ready,
                restarts=restarts,
                hpa_desired=float(hs["desiredReplicas"]) if hpa and "desiredReplicas" in hs else nan,
                hpa_current=float(hs["currentReplicas"]) if hpa and "currentReplicas" in hs else nan,
                hpa_cpu_pct=cpu,
                progressing=next(
                    (c.get("reason", "") for c in ds.get("conditions", []) if c.get("type") == "Progressing"), ""
                ),
            )
        )

    # ---- PG 連線數 ----
    def _loop_pg(self) -> None:
        sql = (
            "select count(*), count(*) filter (where state='active'), count(*) filter (where state='idle'), "
            "count(*) filter (where state like 'idle in transaction%') "
            "from pg_stat_activity where backend_type='client backend' and pid <> pg_backend_pid()"
        )
        cmd = kubectl("exec", "deploy/db", "-c", "postgres", "--", "psql", "-U", "app", "-d", "social", "-tAF,", "-c", sql)
        has_bouncer = _q(kubectl("get", "deployment", "pgbouncer")) is not None
        bcmd = kubectl(
            "exec", "deploy/db", "-c", "postgres", "--", "env", "PGPASSWORD=app",
            "psql", "-h", "pgbouncer", "-U", "app", "-d", "pgbouncer", "-AF,", "-c", "SHOW POOLS",
        )
        while not self._stop.is_set():
            tick = time.monotonic()
            if has_bouncer:
                self._sample_bouncer(bcmd)
            out = _q(cmd, timeout=10)
            t_s, ts = self._t()
            nan = float("nan")
            try:
                tot, act, idle, iit = (float(x) for x in (out or "").strip().split(","))
                self.pg.append(PgSample(t_s, ts, tot, act, idle, iit, 1))
            except ValueError:
                self.pg.append(PgSample(t_s, ts, nan, nan, nan, nan, 0))  # too many clients 時 psql 也連不上
            self._stop.wait(max(0.0, self.pg_every_s - (time.monotonic() - tick)))

    def _sample_bouncer(self, cmd: list[str]) -> None:
        out = _q(cmd, timeout=10)
        t_s, ts = self._t()
        if not out:
            return
        lines = [ln for ln in out.splitlines() if "," in ln]
        if len(lines) < 2:
            return
        head = lines[0].split(",")
        for ln in lines[1:]:
            row = dict(zip(head, ln.split(",")))
            if row.get("database") != "social":
                continue

            def f(k: str) -> float:
                try:
                    return float(row.get(k, "nan"))
                except ValueError:
                    return float("nan")

            self.bouncer.append(
                BouncerSample(t_s, ts, f("cl_active"), f("cl_waiting"), f("sv_active"), f("sv_idle"),
                              f("maxwait") + f("maxwait_us") / 1e6)
            )

    # ---- 中途動作 ----
    def _loop_actions(self) -> None:
        for a in self.actions:
            if self._stop.wait(max(0.0, a.at_s - (time.monotonic() - self._t0))):
                return
            t_s, ts = self._t()
            cmd = kubectl(*a.kubectl)
            print(f"    [k8s] t={t_s:.0f}s {a.label}: {' '.join(cmd)}", flush=True)
            try:
                out = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
                rc, text = out.returncode, (out.stdout + out.stderr).strip()
            except subprocess.SubprocessError as e:
                rc, text = -1, str(e)
            self.done_actions.append(ActionRecord(t_s, ts, a.label, " ".join(cmd), rc, text[:500]))

    # ---- 輸出 ----
    def write(self, run_dir: Path) -> None:
        _write_csv(run_dir / "pods.csv", self.pods, PodSample)
        _write_csv(run_dir / "deploy.csv", self.deploys, DeploySample)
        _write_csv(run_dir / "pg_conns.csv", self.pg, PgSample)
        if self.bouncer:
            _write_csv(run_dir / "pgbouncer.csv", self.bouncer, BouncerSample)
        _write_csv(run_dir / "actions.csv", self.done_actions, ActionRecord)
        _write_csv(run_dir / "pod_lifecycle.csv", list(self.lifecycle.values()), Lifecycle)


# ============================================================ cgroup：CPU throttling


@dataclass
class CgroupSample:
    ts: float
    phase: str  # start / end
    pod: str
    usage_usec: int
    nr_periods: int
    nr_throttled: int
    throttled_usec: int
    cpu_max: str  # 例如 "100000 100000" = 每 100ms 可用 100ms（1 核）


def cgroup_snapshot(phase: str) -> list[CgroupSample]:
    """每個 Running 的 app Pod 讀一次 /sys/fs/cgroup/cpu.stat（cgroup v2，容器內看到的就是自己的 cgroup）。"""
    out: list[CgroupSample] = []
    for p in _pods_json(f"app={APP_DEPLOYMENT}"):
        if p.get("status", {}).get("phase") != "Running" or p["metadata"].get("deletionTimestamp"):
            continue
        name = p["metadata"]["name"]
        raw = _q(kubectl("exec", name, "-c", APP_CONTAINER, "--", "cat", "/sys/fs/cgroup/cpu.stat", "/sys/fs/cgroup/cpu.max"))
        if not raw:
            continue
        stat: dict[str, int] = {}
        cpu_max = ""
        for line in raw.splitlines():
            parts = line.split()
            if len(parts) == 2 and parts[1].isdigit() and not parts[0].isdigit() and parts[0] != "max":
                stat[parts[0]] = int(parts[1])
            else:
                cpu_max = line.strip()
        out.append(
            CgroupSample(
                ts=time.time(),
                phase=phase,
                pod=name,
                usage_usec=stat.get("usage_usec", 0),
                nr_periods=stat.get("nr_periods", 0),
                nr_throttled=stat.get("nr_throttled", 0),
                throttled_usec=stat.get("throttled_usec", 0),
                cpu_max=cpu_max,
            )
        )
    return out


def write_cgroup(path: Path, samples: list[CgroupSample]) -> None:
    _write_csv(path, samples, CgroupSample)


# ============================================================ 收尾：events 與 log


def collect_artifacts(run_dir: Path, since_ts: float) -> None:
    """since_ts：只留這一輪部署之後的 events（namespace 的 events 會保留約 1 小時，混著上一輪的）。"""
    raw = _q(kubectl("get", "events", "-o", "json"))
    rows = []
    if raw:
        for e in json.loads(raw)["items"]:
            ts = _parse_ts(e.get("lastTimestamp") or e.get("eventTime") or e["metadata"].get("creationTimestamp"))
            first = _parse_ts(e.get("firstTimestamp") or e.get("eventTime"))
            obj = e.get("involvedObject", {})
            if (ts or 0) < since_ts - 1:
                continue
            rows.append(
                {
                    "first_ts": f"{first:.3f}" if first else "",
                    "last_ts": f"{ts:.3f}" if ts else "",
                    "count": e.get("count", 1) or 1,
                    "type": e.get("type", ""),
                    "reason": e.get("reason", ""),
                    "object": f"{obj.get('kind', '')}/{obj.get('name', '')}",
                    "message": (e.get("message") or "").replace("\n", " ")[:400],
                }
            )
    rows.sort(key=lambda r: r["first_ts"])
    with (run_dir / "events.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["first_ts", "last_ts", "count", "type", "reason", "object", "message"])
        w.writeheader()
        w.writerows(rows)

    parts: list[str] = []
    for p in _pods_json(f"app={APP_DEPLOYMENT}"):
        name = p["metadata"]["name"]
        restarts = sum(c.get("restartCount", 0) for c in p.get("status", {}).get("containerStatuses", []))
        if restarts:
            prev = _q(kubectl("logs", name, "-c", APP_CONTAINER, "--previous", "--timestamps", "--tail=2000"))
            parts.append(f"===== {name}（--previous，重啟前那一次）=====\n{prev or '(無)'}")
        cur = _q(kubectl("logs", name, "-c", APP_CONTAINER, "--timestamps", "--tail=5000"))
        parts.append(f"===== {name} =====\n{cur or '(無)'}")
    (run_dir / "app_logs.txt").write_text("\n".join(parts), encoding="utf-8")
    # 完整的 Pod status（含每個容器的 lastState：exit code、reason、finishedAt）—— OOM / crash 的直接證據
    full = _q(kubectl("get", "pods", "-o", "json"))
    (run_dir / "pods_final.json").write_text(full or "{}", encoding="utf-8")
    wide = _q(kubectl("get", "pods,deployments,hpa", "-o", "wide"))
    (run_dir / "k8s_final.txt").write_text(wide or "", encoding="utf-8")


def write_report(path: Path, report: DeployReport, where: dict[str, str], extra: dict | None = None) -> None:
    data = {
        "context": CONTEXT,
        "namespace": NAMESPACE,
        "deploy_started_ts": round(report.started_ts, 3),
        "apply_db_s": round(report.apply_db_s, 1),
        "apply_app_s": round(report.apply_app_s, 1),
        "env_source": where,
        "pods": [asdict(p) for p in report.pods],
        "warnings": report.warnings,
        **(extra or {}),
    }
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def smoke_adjust(run: Run) -> Run:
    """smoke：K8s 輪次至少要撐到中途動作發生 —— 時長最多 20 秒、動作提前到第 6 秒。"""
    k = run.k8s
    assert k is not None
    update: dict = {}
    if run.users is not None:
        update["duration_s"] = SMOKE_DURATION_S
    actions = [a.model_copy(update={"at_s": min(a.at_s, SMOKE_ACTION_AT_S)}) for a in k.actions]
    update["k8s"] = k.model_copy(update={"actions": actions})
    return run.model_copy(update=update)


def service_url(name: str = "app", port: int = 8000) -> str:
    """Service 的 ClusterIP 網址（不經 DNS）。查不到就退回 DNS 名稱。"""
    ip = _q(kubectl("get", "service", name, "-o", "jsonpath={.spec.clusterIP}"))
    if not ip or not ip.strip():
        warn(f"查不到 Service {name} 的 ClusterIP，改用 DNS 名稱")
        return APP_URL
    return f"http://{ip.strip()}:{port}"


def cluster_ok() -> bool:
    return _q(kubectl("get", "nodes", ns=False), timeout=15) is not None


def warn(msg: str) -> None:
    print(f"[labkit.k8s] 警告：{msg}", file=sys.stderr)


__all__ = [
    "APP_URL",
    "ClusterWatcher",
    "cgroup_snapshot",
    "cluster_ok",
    "service_url",
    "collect_artifacts",
    "deploy",
    "dump",
    "kubectl",
    "load_manifests",
    "render",
    "smoke_adjust",
    "teardown",
    "write_cgroup",
    "write_report",
]

