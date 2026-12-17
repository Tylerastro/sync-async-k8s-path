"""C3 的旁支檢查：Locust 端每秒開幾條新連線？

為什麼有這支：C3 用 ClusterIP 重跑後，fixed4 在 2,000 users 時就出現大量
`OSError(99, 'Cannot assign requested address')`：Locust 容器的本機 port（32768–60999，共 28,232 個）用完了。
keep-alive 正常的話，每個 user 只佔一條連線、一個 port；用完代表連線一直在關掉重開，關掉的那一方留下 TIME_WAIT（60 秒）。

做法：部署 C3 的 manifests、2 個 Pod（不開 HPA；同 conn_probe.py），Locust 打 ClusterIP，每 5 秒在 Locust 容器裡
數連到 :8000 的 ESTABLISHED / TIME_WAIT，並在 app Pod 裡數同樣的東西（TIME_WAIT 在哪一邊 = 誰先關連線）。

    case             user class（locustfile）                 users
    social           SocialUser（locustfile.py）        200
    healthz          ConnUser（probe_locustfile.py）    200

跑法（要拿 CPU 鎖；跑完會刪掉 namespace loadtest）：
    uv run python labs/c3_hpa/churn_check.py          # 200 users、2 個 Pod → states.csv
    uv run python labs/c3_hpa/churn_check.py high     # 2,000 users、4 個 Pod → states_high.csv
輸出：labs/c3_hpa/results/churn_check/
"""

from __future__ import annotations

import csv
import subprocess
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent / "results" / "churn_check"
NS = "loadtest"
DURATION_S = 40
USERS = 200
# 第二組：高負載（python churn_check.py high）—— 4 個 Pod、2,000 users、90 秒，只跑 SocialUser
HIGH = {"users": 2000, "replicas": 4, "duration_s": 90}

# 數連到 / 來自 :8000（0x1F40）的 TCP 狀態；local=True 看 local port（server 端），False 看 remote port（client 端）
COUNT = (
    "import sys\n"
    "side=sys.argv[1]\n"
    "n={'01':0,'06':0}\n"
    "for f in ('/proc/net/tcp','/proc/net/tcp6'):\n"
    "    for line in open(f).readlines()[1:]:\n"
    "        p=line.split()\n"
    "        addr=p[1] if side=='local' else p[2]\n"
    "        if addr.endswith(':1F40') and p[3] in n: n[p[3]]+=1\n"
    "print(n['01'], n['06'])"
)


@dataclass
class StateSample:
    case: str
    t_s: float
    where: str  # locust 或 app Pod 名稱
    established: int
    time_wait: int


def k(*args: str) -> str:
    return subprocess.run(["kubectl", "--context", "orbstack", "-n", NS, *args], capture_output=True, text=True).stdout


def locust_container() -> str | None:
    out = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True).stdout
    names = [n for n in out.split() if "locust-run" in n]
    return names[0] if names else None


def sample(case: str, t0: float, stop: threading.Event, rows: list[StateSample]) -> None:
    pods = k("get", "pods", "-l", "app=app", "-o", "jsonpath={.items[*].metadata.name}").split()
    i = 1
    while not stop.wait(max(0.0, t0 + i * 5 - time.time())):
        t = round(time.time() - t0, 1)
        c = locust_container()
        if c:
            out = subprocess.run(["docker", "exec", c, "python", "-c", COUNT, "remote"], capture_output=True, text=True).stdout.split()
            if len(out) == 2:
                rows.append(StateSample(case, t, "locust", int(out[0]), int(out[1])))
        for p in pods:
            out = k("exec", p, "-c", "app", "--", "python", "-c", COUNT, "local").split()
            if len(out) == 2:
                rows.append(StateSample(case, t, p, int(out[0]), int(out[1])))
        i += 1


def run(
    case: str, user_class: str, host: str, rows: list[StateSample], users: int = USERS, duration_s: int = DURATION_S
) -> None:
    out_dir = OUT / case
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "docker", "compose", "run", "--rm", "--no-deps", "-T", "-v", f"{out_dir}:/mnt/out",
        "locust", "-f", "/mnt/labs/c3_hpa/churn_locustfile.py", user_class, "--host", host, "--headless",
        "-u", str(users), "-r", "100", "-t", f"{duration_s}s", "--csv", "/mnt/out/locust",
    ]  # fmt: skip
    proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=(out_dir / "locust.log").open("w"))
    t0 = time.time()
    stop = threading.Event()
    th = threading.Thread(target=sample, args=(case, t0, stop, rows))
    th.start()
    proc.wait()
    stop.set()
    th.join()
    time.sleep(65)  # 等上一輪的 TIME_WAIT（60 秒）消失，下一輪才從乾淨的狀態開始


def main() -> None:
    from conn_probe import deploy  # 同一個資料夾；直接用 uv run python labs/c3_hpa/churn_check.py 執行時可以 import

    OUT.mkdir(parents=True, exist_ok=True)
    import sys

    high = "high" in sys.argv[1:]
    deploy()
    if high:
        k("scale", "deploy/app", f"--replicas={HIGH['replicas']}")
        k("rollout", "status", "deploy/app", "--timeout=180s")
    time.sleep(15)  # Pod Ready 之後 Service 的 endpoint 還要一下子才會更新（B1）；太早開打，連線全落在同一個 Pod
    ip = k("get", "service", "app", "-o", "jsonpath={.spec.clusterIP}").strip()
    host = f"http://{ip}:8000"
    rows: list[StateSample] = []
    if high:
        run("social_high", "SocialUser", host, rows, users=HIGH["users"], duration_s=HIGH["duration_s"])
    else:
        run("social", "SocialUser", host, rows)
        run("healthz", "ConnUser", host, rows)
    name = "states_high.csv" if high else "states.csv"
    with (OUT / name).open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(asdict(rows[0]).keys()))
        w.writeheader()
        for r in rows:
            w.writerow(asdict(r))
    print("wrote", OUT / name)
    subprocess.run(["kubectl", "--context", "orbstack", "delete", "namespace", NS, "--wait=true"], check=False)


if __name__ == "__main__":
    main()
