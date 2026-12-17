"""C3 的旁支檢查：攻擊機 → 靶機這條網路路徑，同時撐得住幾條連線？

為什麼有這支：C3 的 hpa 那輪，2 個 Pod 都 Ready，3,000 users 時 RPS 卻和固定 1 Pod 一樣，
第 2 個 Pod 幾乎沒有 CPU。要先確定「加 Pod 沒用」是 K8s 的行為，還是本機測試環境的網路路徑卡住。

做法：2 個 Pod（不開 HPA），用 probe_locustfile.py（每個 user 一條 keep-alive 連線、每 2 秒打一次 /healthz）
從三個位置打，同時每階結束前在每個 app Pod 裡數 :8000 上 ESTABLISHED 的 TCP 連線：

    svc        compose 的 locust 容器 → Service（app.loadtest.svc.cluster.local）——C3 正式數據的路徑
    pod_ip     compose 的 locust 容器 → 第 1 個 Pod 的 IP（繞過 Service 的負載平衡）
    incluster  叢集內的 locust Pod → Service（不經過 compose 網路到 K8s 的那一段）

第二部分（scaleup）：重現 hpa 那輪「第 2 個 Pod Ready 之後幾乎沒流量」。
C3 的 locustfile（SocialUser）、每階 30 秒（10 → 100 → 1000 → 2000 → 3000 users），1 個 Pod 開始，
t = 75 秒（1000 users 那一階）手動 scale 到 2，每 5 秒數一次每個 Pod 上的連線。分別從 compose 與叢集內打：

    scaleup_svc        compose 的 locust 容器 → Service
    scaleup_incluster  叢集內的 locust Pod → Service

跑法（要拿 CPU 鎖；跑完會刪掉 namespace loadtest）：
    uv run python labs/c3_hpa/conn_probe.py            # 兩部分都跑
    uv run python labs/c3_hpa/conn_probe.py scaleup    # 只跑第二部分
"""

from __future__ import annotations

import csv
import subprocess
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LAB = Path(__file__).resolve().parent
OUT = LAB / "results" / "conn_probe"
NS = "loadtest"
STEP_SECONDS = 20
STEPS = (500, 1000, 1500, 2000, 2500)
LOCUST_IMAGE = "locustio/locust:2.44.1"  # 和 compose.yaml 的攻擊機同一顆
SVC_HOST = "http://app.loadtest.svc.cluster.local:8000"

# 在 app Pod 裡數 :8000（0x1F40）上 state 01（ESTABLISHED）的連線；app image 沒有 ss，直接讀 /proc/net/tcp
COUNT_CONNS = (
    "import sys\n"
    "n=0\n"
    "for f in ('/proc/net/tcp','/proc/net/tcp6'):\n"
    "    for line in open(f).readlines()[1:]:\n"
    "        p=line.split()\n"
    "        if p[1].endswith(':1F40') and p[3]=='01': n+=1\n"
    "print(n)"
)


@dataclass
class ConnSample:
    target: str
    t_s: float
    pod: str
    established: int


@dataclass
class ProbeResult:
    target: str
    samples: list[ConnSample] = field(default_factory=list)


def k(*args: str, check: bool = True, capture: bool = True) -> str:
    out = subprocess.run(["kubectl", "--context", "orbstack", *args], check=check, capture_output=capture, text=True)
    return out.stdout if capture else ""


def deploy() -> None:
    m = LAB / "manifests"
    k("apply", "-f", str(m / "namespace.yaml"))
    for name in ("secret", "db", "pgbouncer"):
        k("apply", "-f", str(m / f"{name}.yaml"))
    k("-n", NS, "rollout", "status", "deploy/db", "--timeout=180s")
    k("-n", NS, "rollout", "status", "deploy/pgbouncer", "--timeout=180s")
    k("apply", "-f", str(m / "app.yaml"))  # 不 apply hpa.yaml：Pod 數固定
    k("-n", NS, "scale", "deploy/app", "--replicas=2")
    k("-n", NS, "rollout", "status", "deploy/app", "--timeout=180s")
    # locustfile 給叢集內的 locust Pod 用
    k("-n", NS, "create", "configmap", "probe-locustfile", f"--from-file=locustfile.py={LAB / 'probe_locustfile.py'}", check=False)


def app_pods() -> list[tuple[str, str]]:
    out = k("-n", NS, "get", "pods", "-l", "app=app", "-o", "jsonpath={range .items[*]}{.metadata.name} {.status.podIP}{\"\\n\"}{end}")
    # 剛建立的 Pod 還沒有 IP：補空字串
    return [(parts[0], parts[1] if len(parts) > 1 else "") for parts in (line.split() for line in out.splitlines() if line.strip())]


def _count(result: ProbeResult, t0: float, pods: list[tuple[str, str]]) -> None:
    for name, _ in pods:
        n = k("-n", NS, "exec", name, "-c", "app", "--", "python", "-c", COUNT_CONNS, check=False).strip()
        result.samples.append(ConnSample(result.target, round(time.time() - t0, 1), name, int(n) if n.isdigit() else -1))


def sample_conns(result: ProbeResult, t0: float, pods: list[tuple[str, str]], stop: threading.Event) -> None:
    """每階結束前 2 秒取樣一次。"""
    for i in range(len(STEPS)):
        if stop.wait(max(0.0, t0 + (i + 1) * STEP_SECONDS - 2 - time.time())):
            return
        _count(result, t0, pods)


SCALE_STEP_SECONDS = 30
SCALE_AT_S = 75  # 1000 users 那一階的後段，對應 hpa 那輪 HPA 在 1000 users 階段擴到 2


def sample_scaleup(result: ProbeResult, t0: float, stop: threading.Event) -> None:
    """每 5 秒數一次每個 app Pod 的連線；t = SCALE_AT_S 時 scale 到 2。Pod 名單每次重抓（第 2 個 Pod 是中途加的）。"""
    scaled = False
    i = 1
    while not stop.wait(max(0.0, t0 + i * 5 - time.time())):
        if not scaled and time.time() - t0 >= SCALE_AT_S:
            k("-n", NS, "scale", "deploy/app", "--replicas=2")
            scaled = True
        _count(result, t0, app_pods())
        i += 1


def run_compose(target: str, host: str, pods: list[tuple[str, str]]) -> ProbeResult:
    out_dir = OUT / target
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "docker", "compose", "run", "--rm", "--no-deps", "-T", "-v", f"{out_dir}:/mnt/out",
        "-e", f"STEP_SECONDS={STEP_SECONDS}",
        "locust", "-f", "/mnt/labs/c3_hpa/probe_locustfile.py", "ConnUser",
        "--host", host, "--headless", "--csv", "/mnt/out/locust", "--csv-full-history",
    ]  # fmt: skip
    return _run(target, cmd, pods, out_dir)


def run_incluster(
    pods: list[tuple[str, str]],
    target: str = "incluster",
    configmap: str = "probe-locustfile",
    user_class: str = "ConnUser",
    step_seconds: int = STEP_SECONDS,
    sampler=None,
) -> ProbeResult:
    """locust 以 Pod 的形式跑在叢集裡；CSV 寫到 /tmp，結束前 cat 到 stdout，從 kubectl logs 取回。"""
    out_dir = OUT / target
    out_dir.mkdir(parents=True, exist_ok=True)
    overrides = (
        '{"spec":{"enableServiceLinks":false,"containers":[{"name":"probe","image":"' + LOCUST_IMAGE + '",'
        '"command":["sh","-c","locust -f /cfg/locustfile.py ' + user_class + ' --host ' + SVC_HOST + ' --headless '
        '--csv /tmp/locust --csv-full-history >/dev/null 2>&1; echo ===HISTORY===; cat /tmp/locust_stats_history.csv; '
        'echo ===STATS===; cat /tmp/locust_stats.csv"],'
        '"env":[{"name":"STEP_SECONDS","value":"' + str(step_seconds) + '"}],'
        '"resources":{"requests":{"cpu":"4","memory":"2Gi"},"limits":{"cpu":"4","memory":"2Gi"}},'
        '"volumeMounts":[{"name":"cfg","mountPath":"/cfg"}]}],'
        '"volumes":[{"name":"cfg","configMap":{"name":"' + configmap + '"}}]}}'
    )
    cmd = [
        "kubectl", "--context", "orbstack", "-n", NS, "run", "probe", "--image", LOCUST_IMAGE,
        "--image-pull-policy=IfNotPresent", "--restart=Never", "--overrides", overrides,
    ]  # fmt: skip
    result = ProbeResult(target)
    subprocess.run(cmd, check=True, capture_output=True)
    k("-n", NS, "wait", "--for=condition=Ready", "pod/probe", "--timeout=120s")
    t0 = time.time()
    stop = threading.Event()
    args = (result, t0, stop) if sampler is not None else (result, t0, pods, stop)
    th = threading.Thread(target=sampler or sample_conns, args=args)
    th.start()
    k("-n", NS, "wait", "--for=jsonpath={.status.phase}=Succeeded", "pod/probe", f"--timeout={step_seconds * len(STEPS) + 120}s")
    stop.set()
    th.join()
    logs = k("-n", NS, "logs", "probe")
    hist, stats = logs.split("===HISTORY===\n", 1)[1].split("===STATS===\n", 1)
    (out_dir / "locust_stats_history.csv").write_text(hist)
    (out_dir / "locust_stats.csv").write_text(stats)
    k("-n", NS, "delete", "pod", "probe", "--wait=true")
    return result


def _run(target: str, cmd: list[str], pods: list[tuple[str, str]], out_dir: Path, sampler=None) -> ProbeResult:
    result = ProbeResult(target)
    proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=(out_dir / "locust.log").open("w"))
    t0 = time.time()
    stop = threading.Event()
    args = (result, t0, stop) if sampler is not None else (result, t0, pods, stop)
    th = threading.Thread(target=sampler or sample_conns, args=args)
    th.start()
    proc.wait()
    stop.set()
    th.join()
    return result


def write_conns(results: list[ProbeResult], name: str) -> None:
    with (OUT / name).open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(asdict(ConnSample("", 0, "", 0)).keys()))
        w.writeheader()
        for r in results:
            for s in r.samples:
                w.writerow(asdict(s))
    print("wrote", OUT / name)


def reset_to_one_pod() -> None:
    k("-n", NS, "scale", "deploy/app", "--replicas=1")
    # 等多出來的 Pod 真的消失，只剩 1 個（Terminating 的 Pod 還有連線會干擾計數）
    for _ in range(90):
        if len(app_pods()) == 1:
            break
        time.sleep(1)
    k("-n", NS, "rollout", "status", "deploy/app", "--timeout=120s")


def scaleup() -> list[ProbeResult]:
    m = LAB / "locustfile.py"
    k("-n", NS, "create", "configmap", "c3-locustfile", f"--from-file=locustfile.py={m}", check=False)
    out: list[ProbeResult] = []
    reset_to_one_pod()
    out_dir = OUT / "scaleup_svc"
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "docker", "compose", "run", "--rm", "--no-deps", "-T", "-v", f"{out_dir}:/mnt/out",
        "-e", f"STEP_SECONDS={SCALE_STEP_SECONDS}",
        "locust", "-f", "/mnt/labs/c3_hpa/locustfile.py", "SocialUser",
        "--host", SVC_HOST, "--headless", "--csv", "/mnt/out/locust", "--csv-full-history",
    ]  # fmt: skip
    out.append(_run("scaleup_svc", cmd, [], out_dir, sampler=sample_scaleup))
    reset_to_one_pod()
    out.append(
        run_incluster([], "scaleup_incluster", "c3-locustfile", "SocialUser", SCALE_STEP_SECONDS, sampler=sample_scaleup)
    )
    return out


def main() -> None:
    import sys

    OUT.mkdir(parents=True, exist_ok=True)
    deploy()
    if "scaleup" not in sys.argv[1:]:
        pods = app_pods()
        print("pods:", pods)
        write_conns(
            [
                run_compose("svc", SVC_HOST, pods),
                run_compose("pod_ip", f"http://{pods[0][1]}:8000", pods),
                run_incluster(pods),
            ],
            "conns.csv",
        )
    write_conns(scaleup(), "scaleup_conns.csv")
    k("delete", "namespace", NS, "--wait=true")


if __name__ == "__main__":
    main()
