"""壓測期間在背景輪詢 `docker stats`，記下每個容器的 CPU / MEM（鐵則 1：兩側資源都要看）。

用 `--no-stream` 輪詢而不是串流模式：串流輸出夾著清畫面的 ANSI 碼、
新容器（locust run）出現時的行為也依 CLI 版本而異；輪詢每次都是乾淨的一份快照。
一次 `docker stats --no-stream` 本身就要 1–2 秒（daemon 要取兩次樣本才算得出 CPU%），
所以實際間隔 ≈ max(interval, 指令耗時)。
"""

import json
import math
import re
import subprocess
import threading
import time
from dataclasses import asdict, dataclass, fields
from pathlib import Path

import pandas as pd

COLUMNS = ["t_s", "container", "role", "cpu_pct", "mem_mib", "mem_limit_mib"]

# docker stats 的 MemUsage 例：「74.88MiB / 256MiB」「1.2GiB / 2GiB」「512KiB / 1GiB」「0B / 0B」
_SIZE_RE = re.compile(r"^\s*([\d.]+)\s*([KMGTP]?i?B)\s*$", re.IGNORECASE)
_TO_MIB = {
    "b": 1 / 1024**2,
    "kib": 1 / 1024,
    "mib": 1.0,
    "gib": 1024.0,
    "tib": 1024.0**2,
    # 十進位單位（某些 docker 版本會用）
    "kb": 1000 / 1024**2,
    "mb": 1000**2 / 1024**2,
    "gb": 1000**3 / 1024**2,
    "tb": 1000**4 / 1024**2,
}


@dataclass
class ResourceSample:
    t_s: float  # 相對於 Locust 啟動的秒數
    container: str
    role: str  # app / db / locust / pgbouncer（K8s）/ other
    cpu_pct: float  # 100% = 一顆核心
    mem_mib: float
    mem_limit_mib: float


def parse_size_mib(text: str) -> float:
    m = _SIZE_RE.match(text or "")
    if not m:
        return math.nan
    value, unit = m.groups()
    return float(value) * _TO_MIB.get(unit.lower(), math.nan)


def parse_mem_usage(text: str) -> tuple[float, float]:
    """「74.88MiB / 256MiB」→ (74.88, 256.0)。"""
    used, _, limit = (text or "").partition("/")
    return parse_size_mib(used), parse_size_mib(limit)


def parse_cpu(text: str) -> float:
    try:
        return float((text or "").strip().rstrip("%"))
    except ValueError:
        return math.nan  # 容器剛啟動 / 剛停止時會是 "--"


# K8s 模式：OrbStack 的 K8s 用 docker 當 runtime，Pod 的容器帶 io.kubernetes.* label。
# loadtest namespace 裡的容器名 → role；pause 容器（container name = POD）不採樣。
K8S_NAMESPACE = "loadtest"
K8S_ROLES = {"app": "app", "postgres": "db", "pgbouncer": "pgbouncer"}


def classify(
    name: str,
    project: str,
    labels: dict[str, tuple[str, str]] | None = None,
    k8s_labels: dict[str, tuple[str, str]] | None = None,
) -> str:
    """容器名 → role。優先看 compose label，對不到再用命名慣例（<project>-app-1、<project>-locust-run-xxxx）。

    K8s 的容器（k8s_<container>_<pod>_<ns>_…）看 io.kubernetes.* label：loadtest 裡的 app / postgres / pgbouncer
    分別歸為 app / db / pgbouncer，其他 namespace（kube-system）歸 other，pause 容器回 "pause"（不寫進採樣）。
    """
    if k8s_labels and name in k8s_labels:
        ns, cname = k8s_labels[name]
        if cname == "POD":
            return "pause"
        if ns == K8S_NAMESPACE:
            return K8S_ROLES.get(cname, cname)
        return "other"
    if labels and name in labels:
        proj, service = labels[name]
        if proj == project and service in ("app", "db", "locust"):
            return service
        if proj != project:
            return "other"
    if name.startswith(f"{project}-app-"):
        return "app"
    if name.startswith(f"{project}-db-"):
        return "db"
    if name.startswith(f"{project}-locust"):  # compose run 的容器名：<project>-locust-run-<hash>
        return "locust"
    return "other"


def parse_stats_line(line: str) -> dict | None:
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        return json.loads(line)
    except json.JSONDecodeError:
        return None


class Sampler:
    """背景執行緒：start() 之後每 interval 秒取一次快照，stop() 收工。

    t_s 以 start() 的時間為 0 —— runner 在啟動 Locust 的前一刻呼叫 start()。
    """

    def __init__(self, project: str, *, interval_s: float = 2.0, docker: str = "docker") -> None:
        self.project = project
        self.interval_s = interval_s
        self.docker = docker
        self.samples: list[ResourceSample] = []
        self.errors: list[str] = []
        self._labels: dict[str, tuple[str, str]] = {}
        self._k8s: dict[str, tuple[str, str]] = {}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._t0 = 0.0

    # ---- 生命週期 ----
    def start(self) -> "Sampler":
        self._t0 = time.monotonic()
        self._thread = threading.Thread(target=self._loop, name="labkit-sampler", daemon=True)
        self._thread.start()
        return self

    def stop(self) -> list[ResourceSample]:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=15)
        return self.samples

    def __enter__(self) -> "Sampler":
        return self.start()

    def __exit__(self, *exc) -> None:
        self.stop()

    # ---- 輸出 ----
    def to_frame(self) -> pd.DataFrame:
        if not self.samples:
            return pd.DataFrame(columns=COLUMNS)
        return pd.DataFrame([asdict(s) for s in self.samples], columns=[f.name for f in fields(ResourceSample)])

    def write_csv(self, path: Path) -> Path:
        df = self.to_frame()
        df.to_csv(path, index=False, float_format="%.3f")
        return path

    # ---- 內部 ----
    def _refresh_labels(self) -> None:
        fmt = (
            '{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}'
            '\t{{.Label "io.kubernetes.pod.namespace"}}\t{{.Label "io.kubernetes.container.name"}}'
        )
        try:
            out = subprocess.run(
                [self.docker, "ps", "--format", fmt], capture_output=True, text=True, timeout=10, check=True
            ).stdout
        except (subprocess.SubprocessError, OSError) as e:
            self._note_error(f"docker ps 失敗：{e}")
            return
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) == 5:
                self._labels[parts[0]] = (parts[1], parts[2])
                if parts[3] or parts[4]:
                    self._k8s[parts[0]] = (parts[3], parts[4])

    def _note_error(self, msg: str) -> None:
        # 同一種錯誤只記一次，避免背景執行緒洗版
        if msg not in self.errors:
            self.errors.append(msg)

    def _snapshot(self) -> None:
        started = time.monotonic()
        try:
            proc = subprocess.run(
                [self.docker, "stats", "--no-stream", "--format", "{{json .}}"],
                capture_output=True,
                text=True,
                timeout=15,
            )
        except (subprocess.SubprocessError, OSError) as e:
            self._note_error(f"docker stats 失敗：{e}")
            return
        if proc.returncode != 0:
            self._note_error(f"docker stats rc={proc.returncode}：{proc.stderr.strip()[:200]}")
            return
        # 取樣時間點取指令的中點：CPU% 是 daemon 在這段期間內量的
        t_s = (started + time.monotonic()) / 2 - self._t0
        rows = [r for r in (parse_stats_line(line) for line in proc.stdout.splitlines()) if r]
        if any(r.get("Name", "") not in self._labels for r in rows):
            self._refresh_labels()  # 新容器（例如 locust run、新長出來的 Pod）出現 → 重新對一次 label
        for r in rows:
            name = r.get("Name", "")
            role = classify(name, self.project, self._labels, self._k8s)
            if role == "pause":
                continue
            used, limit = parse_mem_usage(r.get("MemUsage", ""))
            self.samples.append(
                ResourceSample(
                    t_s=round(max(t_s, 0.0), 3),
                    container=name,
                    role=role,
                    cpu_pct=parse_cpu(r.get("CPUPerc", "")),
                    mem_mib=used,
                    mem_limit_mib=limit,
                )
            )

    def _loop(self) -> None:
        self._refresh_labels()
        while not self._stop.is_set():
            tick = time.monotonic()
            self._snapshot()
            remaining = self.interval_s - (time.monotonic() - tick)
            if remaining > 0:
                self._stop.wait(remaining)
