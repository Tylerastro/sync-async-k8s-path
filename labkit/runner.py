"""依 Experiment 依序執行每一輪：設定靶機 → 重置 DB → 開採樣 → 跑 Locust → 收檔。

壓測一律序列執行（同一台 VM、同一組 cpuset，並行就互相污染）。

幾個刻意的設計（每一條都對應一個真實踩過的坑）：
    - 同一份 env 傳給「每一個」compose 指令：只要有一個指令沒看到 DB_POOL_SIZE，
      compose 就會悄悄用預設 pool=5 把 app 重建回去（A5 的「pool 怎麼掃數據都一樣」）
    - Locust 用 `compose run --no-deps`：不讓 compose 碰 app；開跑前後各驗一次 app 容器 ID 與 env
    - 只起 db + app，不起 locust 的 Web UI 服務
    - 重置用 `down -v`：DB 的資料在匿名 volume，不加 -v 每重置一次就留下一個孤兒 volume
"""

import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from labkit.results import HISTORY_CSV, RESOURCES_CSV, RUN_JSON, STATS_CSV, RunMeta, load_run, mean_cpu
from labkit import k8s
from labkit.sampler import Sampler
from labkit.spec import AppConfig, Experiment, Run

REPO_ROOT = Path(__file__).resolve().parent.parent

SMOKE_MAX_USERS = 20
SMOKE_DURATION_S = 6
TIMEOUT_PAD_S = 120  # 固定時長的輪次：duration + 這麼多秒還沒結束就判定卡住
SHAPE_TIMEOUT_S = 30 * 60  # LoadTestShape 的輪次沒有 -t，給寬鬆上限
SMOKE_SHAPE_TIMEOUT_S = 5 * 60  # smoke 的 shape 輪次靠 locustfile 讀 LAB_SMOKE 縮短；沒縮就逾時提醒
PROGRESS_EVERY_S = 10
FULL_HISTORY = "--csv-full-history"

_RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")  # 會被 rmtree，嚴格限制
_KNOBS = ("DB_POOL_SIZE", "THREADPOOL_SIZE", "LAB")

_image_built = False  # 一個 process 只 build 一次 app image（run all 也只 build 一次）


class ExperimentFailed(RuntimeError):
    """有輪次失敗（沒產出 locust_stats.csv、compose 起不來…）。成功的輪次仍在 out_dirs。"""

    def __init__(self, lab: str, failed: list[str], out_dirs: list[Path]) -> None:
        super().__init__(f"{lab}：{len(failed)} 輪失敗：{', '.join(failed)}")
        self.lab = lab
        self.failed = failed
        self.out_dirs = out_dirs


@dataclass
class Preflight:
    project: str
    docker_cpus: int
    foreign_containers: list[str]
    cpusets: dict[str, str]
    git_sha: str


@dataclass
class LocustOutcome:
    ok: bool  # locust_stats.csv 有產出
    exit_code: int | None  # Locust 有任何失敗請求就回 1，不代表這輪壞掉
    timed_out: bool
    started_at: datetime
    ended_at: datetime
    warnings: list[str] = field(default_factory=list)


@dataclass
class AppState:
    container_id: str
    env: dict[str, str]


# ============================================================ 指令執行


class _Shell:
    """所有 docker / compose 指令的出口：同一份 env、從 repo root 執行、dry-run 時只印不跑。"""

    def __init__(self, *, dry_run: bool) -> None:
        self.dry_run = dry_run
        self.env: dict[str, str] = dict(os.environ)

    def set_env(self, env: dict[str, str]) -> None:
        self.env = env

    def env_diff(self) -> str:
        parts = [f"{k}={self.env[k]}" for k in _KNOBS if k in self.env and os.environ.get(k) != self.env[k]]
        return " ".join(parts)

    def show(self, cmd: list[str]) -> None:
        diff = self.env_diff()
        prefix = f"[env {diff}] " if diff else ""
        print(f"  $ {prefix}{shlex.join(cmd)}", flush=True)

    def run(
        self, cmd: list[str], *, check: bool = True, capture: bool = False, timeout: float | None = None, quiet=False
    ) -> subprocess.CompletedProcess | None:
        if not quiet:
            self.show(cmd)
        if self.dry_run:
            return None
        return subprocess.run(
            cmd,
            cwd=REPO_ROOT,
            env=self.env,
            check=check,
            text=True,
            capture_output=capture,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )

    def query(self, cmd: list[str], *, timeout: float = 30) -> str | None:
        """唯讀查詢（docker info / ps / inspect / compose config）：dry-run 也照跑；失敗回 None。"""
        try:
            out = subprocess.run(
                cmd, cwd=REPO_ROOT, env=self.env, capture_output=True, text=True, timeout=timeout, check=True
            )
            return out.stdout
        except (subprocess.SubprocessError, OSError):
            return None

    def compose(self, *args: str, **kw) -> subprocess.CompletedProcess | None:
        return self.run(["docker", "compose", *args], **kw)


# ============================================================ 開跑前檢查


def _git_sha() -> str:
    try:
        sha = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=True
        ).stdout.strip()
        dirty = subprocess.run(
            ["git", "status", "--porcelain"], cwd=REPO_ROOT, capture_output=True, text=True, check=True
        ).stdout.strip()
        return f"{sha}-dirty" if dirty else sha
    except (subprocess.SubprocessError, OSError):
        return "unknown"


def _default_project_name() -> str:
    # compose 的預設：目錄名轉小寫、只留 [a-z0-9_-]
    return re.sub(r"[^a-z0-9_-]", "", REPO_ROOT.name.lower())


def _max_core(cpuset: str) -> int:
    nums = [int(n) for n in re.findall(r"\d+", cpuset or "")]
    return max(nums) if nums else -1


def preflight(shell: _Shell, *, k8s_lab: bool = False) -> Preflight:
    """k8s_lab=True（B、C 系列）：kube-system 的容器（coredns、metrics-server…）是受測平台的一部分，不算外來容器。"""
    import json

    project = os.environ.get("COMPOSE_PROJECT_NAME") or _default_project_name()
    cpusets: dict[str, str] = {}
    raw = shell.query(["docker", "compose", "config", "--format", "json"])
    if raw:
        cfg = json.loads(raw)
        project = cfg.get("name") or project
        cpusets = {name: svc.get("cpuset", "") for name, svc in cfg.get("services", {}).items() if svc.get("cpuset")}

    info = shell.query(["docker", "info", "--format", "{{.NCPU}}"])
    cpus = int(info.strip()) if info and info.strip().isdigit() else 0

    fmt = (
        '{{.Names}}\t{{.Label "com.docker.compose.project"}}'
        '\t{{.Label "io.kubernetes.pod.namespace"}}\t{{.Label "io.kubernetes.container.name"}}'
    )
    ps = shell.query(["docker", "ps", "--format", fmt]) or ""
    foreign = sorted(
        parts[0]
        for parts in (line.split("\t") for line in ps.splitlines() if line)
        # 本專案的 compose 容器、K8s 的 loadtest namespace（B、C 系列的靶機）、K8s 的 pause 容器（不吃 CPU）不算
        if parts[1] != project and not (len(parts) == 4 and (parts[2] == "loadtest" or parts[3] == "POD"))
    )
    if k8s_lab:
        system = [n for n in foreign if "_kube-system_" in n]
        foreign = [n for n in foreign if n not in system]
        if system:
            print(f"  K8s 系統元件 {len(system)} 個（kube-system）：受測平台的一部分，不算外來容器")

    print(f"  docker：{cpus or '?'} vCPU · compose project：{project} · cpuset：{cpusets or '?'}")
    need = max((_max_core(c) for c in cpusets.values()), default=-1) + 1
    if cpus and need and cpus < need:
        _banner(
            [
                f"VM 只有 {cpus} 顆 vCPU，但 compose.yaml 的 cpuset 用到第 {need - 1} 號核心。",
                "容器會起不來 —— 先調大 VM 的 CPU，或縮小 compose.yaml 的 cpuset。",
            ]
        )
    if foreign:
        _banner(
            [
                f"數據衛生警告：VM 上有 {len(foreign)} 個不屬於本專案（{project}）的容器在跑：",
                *[f"  - {n}" for n in foreign],
                "cpuset 只鎖住本專案的容器，其他容器照樣會排到同一批核心 → 數字可能被污染。",
                "正式數據請先 docker stop 它們。（名單會記進每輪的 run.json）",
            ]
        )
    if cpus == 0 and not shell.dry_run:
        raise RuntimeError("docker info 失敗：Docker / OrbStack 有在跑嗎？")
    return Preflight(project=project, docker_cpus=cpus, foreign_containers=foreign, cpusets=cpusets, git_sha=_git_sha())


def _banner(lines: list[str]) -> None:
    sys.stdout.flush()  # stderr 不經緩衝，先把 stdout 吐完，順序才對得上
    bar = "!" * 78
    print(f"\n{bar}", file=sys.stderr)
    for line in lines:
        print(f"!! {line}", file=sys.stderr)
    print(f"{bar}\n", file=sys.stderr, flush=True)


def _validate(lab: str, runs: list[Run]) -> None:
    errors: list[str] = []
    seen: set[str] = set()
    if not (REPO_ROOT / "labs" / lab / "locustfile.py").exists():
        errors.append(f"labs/{lab}/locustfile.py 不存在")
    for r in runs:
        if not _RUN_ID_RE.match(r.id):
            errors.append(f"run id {r.id!r} 只能用英數、_ . -，且不能以 _ 開頭（results/_archive* 是保留名）")
        if r.id in seen:
            errors.append(f"run id {r.id!r} 重複")
        seen.add(r.id)
        if r.users is not None and r.duration_s is None:
            errors.append(f"{r.id}：給了 users 卻沒給 duration_s（Locust 會跑到天荒地老）")
        if r.users is None and (r.spawn_rate is not None or r.duration_s is not None):
            errors.append(f"{r.id}：users=None（交給 LoadTestShape）時不該給 spawn_rate / duration_s")
        if r.processes and FULL_HISTORY in r.extra_args:
            errors.append(
                f"{r.id}：--processes 不能配 {FULL_HISTORY}（worker 啟動即死、master 以 rc=0 假裝收工）"
            )
    if errors:
        raise ValueError("experiment 設定有誤：\n  - " + "\n  - ".join(errors))


# ============================================================ 單輪的組成


def effective_run(run: Run, smoke: bool) -> Run:
    """smoke：users ≤ 20、一次全部生出來、跑 6 秒；shape 輪次靠 locustfile 讀 LAB_SMOKE=1 自己縮。"""
    if not smoke:
        return run
    update: dict = {"locust_env": {**run.locust_env, "LAB_SMOKE": "1"}}
    if run.users is not None:
        users = min(run.users, SMOKE_MAX_USERS)
        update |= {"users": users, "spawn_rate": float(users), "duration_s": SMOKE_DURATION_S}
    return run.model_copy(update=update)


def build_env(lab: str, app: AppConfig) -> dict[str, str]:
    return {**os.environ, **app.env(), "LAB": lab}


def _num(v: float) -> str:
    return str(int(v)) if float(v).is_integer() else str(v)


def locust_command(lab: str, run: Run, run_dir: Path, host: str = "http://app:8000") -> list[str]:
    cmd = ["docker", "compose", "run", "--rm", "--no-deps", "-T", "-v", f"{run_dir.resolve()}:/mnt/out"]
    for k, v in run.locust_env.items():
        cmd += ["-e", f"{k}={v}"]
    cmd += ["locust", "-f", f"/mnt/labs/{lab}/locustfile.py", *run.user_classes]
    cmd += ["--host", host, "--headless"]
    if run.users is not None:
        spawn = run.spawn_rate if run.spawn_rate is not None else run.users
        cmd += ["-u", str(run.users), "-r", _num(spawn), "-t", f"{run.duration_s}s"]
    if run.processes:
        cmd += ["--processes", str(run.processes)]
    cmd += ["--csv", "/mnt/out/locust", "--html", "/mnt/out/report.html"]
    extra = list(run.extra_args)
    if not run.processes and FULL_HISTORY not in extra:
        # 沒有這個 flag 時，history 的百分位數是「從開跑累積」—— 時間序列看不出劣化。
        # --processes 時不能加（worker 會啟動即死）
        extra.append(FULL_HISTORY)
    return cmd + extra


def _timeout_for(run: Run, smoke: bool) -> float:
    if run.users is None:
        return SMOKE_SHAPE_TIMEOUT_S if smoke else SHAPE_TIMEOUT_S
    return (run.duration_s or 0) + TIMEOUT_PAD_S


# ============================================================ compose 操作


def _ensure_image(shell: _Shell, *, build: bool) -> None:
    global _image_built
    if build and not _image_built:
        # 靶機 image 會帶 labs/*/router.py：程式改過卻沒 rebuild，打到的會是舊端點（cache 命中時只要幾秒）
        # K8s 模式用的也是這顆 image（loadtest-app:stage2，OrbStack 的 K8s 與 docker 共用 image store）
        shell.compose("build", "app")
        _image_built = True  # CLI 一個 process 只會是 dry-run 或真跑其中一種，共用旗標即可


def _reset(shell: _Shell, *, build: bool) -> None:
    shell.compose("down", "-v", "--remove-orphans")
    _ensure_image(shell, build=build)
    shell.compose("up", "-d", "--wait", "--wait-timeout", "180", "db", "app")


def _app_state(shell: _Shell) -> AppState | None:
    if shell.dry_run:
        return None
    cid = (shell.query(["docker", "compose", "ps", "-q", "app"]) or "").strip()
    if not cid:
        return None
    import json

    raw = shell.query(["docker", "inspect", "-f", "{{json .Config.Env}}", cid])
    env: dict[str, str] = {}
    if raw:
        for item in json.loads(raw):
            k, _, v = item.partition("=")
            env[k] = v
    return AppState(container_id=cid, env=env)


def _verify_app(state: AppState | None, app: AppConfig) -> None:
    if state is None:
        raise RuntimeError("找不到 app 容器（compose up 失敗？）")
    for k, want in app.env().items():
        got = state.env.get(k)
        if got != want:
            raise RuntimeError(f"app 容器的 {k}={got}，預期 {want} —— 旋鈕沒生效，這輪數據會是假的")


def _cleanup_locust_containers(project: str) -> None:
    """逾時 / Ctrl-C 時 compose run 被殺掉，容器可能還在跑 —— 用 label 找出來砍掉（只砍本專案的 locust run）。"""
    labels = [
        f"label=com.docker.compose.project={project}",
        "label=com.docker.compose.service=locust",
        "label=com.docker.compose.oneoff=True",
    ]
    cmd = ["docker", "ps", "-q"] + [x for lab in labels for x in ("--filter", lab)]
    ids = subprocess.run(cmd, capture_output=True, text=True).stdout.split()
    if ids:
        print(f"  清掉殘留的 locust 容器：{' '.join(ids)}", file=sys.stderr)
        subprocess.run(["docker", "rm", "-f", *ids], capture_output=True)


# ============================================================ Locust


_NOTABLE = re.compile(r"(ERROR|CRITICAL|Traceback|Exception|error:|Error:|Killed|exited with)")
_MAX_NOTABLE = 15


def _tail_history(path: Path) -> dict[str, str] | None:
    """讀 history CSV 的表頭與最後一筆 Aggregated —— 給進度列用，不必整檔解析。"""
    try:
        with path.open("rb") as f:
            header = f.readline().decode().strip().split(",")
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 16384))
            lines = f.read().decode(errors="ignore").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        cells = line.split(",")
        if len(cells) == len(header) and cells[3] == "Aggregated":
            return dict(zip(header, cells))
    return None


def _progress(run_id: str, elapsed: float, run_dir: Path) -> None:
    row = _tail_history(run_dir / "locust_stats_history.csv")
    if not row:
        print(f"    [{run_id}] {elapsed:4.0f}s  （等待 Locust 輸出…）", flush=True)
        return
    p95 = row.get("95%", "N/A")
    print(
        f"    [{run_id}] {elapsed:4.0f}s  users={row.get('User Count')}  "
        f"rps={float(row.get('Requests/s') or 0):.1f}  p95={p95}{'ms' if p95 != 'N/A' else ''}  "
        f"fail/s={float(row.get('Failures/s') or 0):.1f}",
        flush=True,
    )


def _run_locust(shell: _Shell, cmd: list[str], run: Run, run_dir: Path, timeout_s: float, project: str) -> LocustOutcome:
    started = datetime.now().astimezone()
    warnings: list[str] = []
    log_path = run_dir / "locust.log"
    notable = 0

    proc = subprocess.Popen(
        cmd,
        cwd=REPO_ROOT,
        env=shell.env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        text=True,
        bufsize=1,
        errors="replace",
    )

    def pump() -> None:
        nonlocal notable
        with log_path.open("w", encoding="utf-8") as log:
            assert proc.stdout is not None
            for line in proc.stdout:
                log.write(line)
                log.flush()
                if _NOTABLE.search(line):
                    notable += 1
                    if notable <= _MAX_NOTABLE:
                        print(f"    locust> {line.rstrip()[:200]}", flush=True)
                    elif notable == _MAX_NOTABLE + 1:
                        print("    locust> …（之後的錯誤訊息只寫進 locust.log）", flush=True)

    reader = threading.Thread(target=pump, name="labkit-locust-log", daemon=True)
    reader.start()

    t0 = time.monotonic()
    next_progress = PROGRESS_EVERY_S
    timed_out = False
    try:
        while proc.poll() is None:
            elapsed = time.monotonic() - t0
            if elapsed > timeout_s:
                timed_out = True
                print(f"  !! {run.id} 超過 {timeout_s:.0f}s 還沒結束，強制停止", file=sys.stderr)
                if run.users is None:
                    print("  !! shape 輪次：locustfile 有沒有讀 LAB_SMOKE / 有沒有在最後一階回傳 None？", file=sys.stderr)
                proc.terminate()
                try:
                    proc.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    proc.kill()
                _cleanup_locust_containers(project)
                warnings.append(f"逾時（>{timeout_s:.0f}s）被強制停止")
                break
            if elapsed >= next_progress:
                _progress(run.id, elapsed, run_dir)
                next_progress += PROGRESS_EVERY_S
            time.sleep(0.5)
    except KeyboardInterrupt:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        _cleanup_locust_containers(project)
        raise
    finally:
        reader.join(timeout=10)

    ended = datetime.now().astimezone()
    ok = (run_dir / STATS_CSV).exists()
    return LocustOutcome(
        ok=ok, exit_code=proc.returncode, timed_out=timed_out, started_at=started, ended_at=ended, warnings=warnings
    )


# ============================================================ 主流程


def run_experiment(
    exp: Experiment,
    *,
    results_dir: Path,
    smoke: bool = False,
    only: list[str] | None = None,
    dry_run: bool = False,
    build: bool = True,
) -> list[Path]:
    """回傳每輪的輸出資料夾。有輪次失敗時（清場、印完總表後）丟 ExperimentFailed。

    build：第一次起 app 前先 `docker compose build app`（每個 process 只做一次）。
    """
    lab = exp.lab
    runs = exp.runs
    if only:
        unknown = [i for i in only if i not in {r.id for r in runs}]
        if unknown:
            raise ValueError(f"--only 有不存在的 run id：{unknown}；可用：{[r.id for r in runs]}")
        runs = [r for r in runs if r.id in only]
    _validate(lab, runs)
    results_dir = Path(results_dir)

    mode = "（dry-run：只印指令）" if dry_run else ""
    print(f"\n=== {lab}：{len(runs)} 輪{'（smoke）' if smoke else ''}{mode} → {results_dir}")
    print(f"    {exp.question}")
    shell = _Shell(dry_run=dry_run)
    shell.set_env(build_env(lab, runs[0].app if runs else AppConfig()))
    pre = preflight(shell, k8s_lab=any(r.k8s is not None for r in runs))

    prev_app: AppConfig | None = None
    k8s_used = False
    out_dirs: list[Path] = []
    failed: list[str] = []
    try:
        for i, run in enumerate(runs, 1):
            eff = effective_run(run, smoke)
            run_dir = results_dir / run.id
            env = build_env(lab, run.app)
            shell.set_env(env)
            if run.k8s is not None:
                # K8s 輪次（B、C 系列）：compose 的靶機先關掉，兩邊不能同時吃 CPU
                k8s_used = True
                prev_app = None  # 下一輪若回到 compose，強制重置
                print(f"\n--- [{i}/{len(runs)}] {run.id} · {run.label}（K8s）")
                try:
                    k8s_ok = _run_k8s_round(shell, exp, run, eff, run_dir, pre, smoke=smoke, build=build)
                except (subprocess.CalledProcessError, subprocess.TimeoutExpired, RuntimeError, OSError, ValueError) as e:
                    detail = getattr(e, "stderr", "") or ""
                    print(f"  !! {run.id} 失敗：{e} {detail.strip()[:400]}", file=sys.stderr)
                    k8s_ok = False
                if k8s_ok:
                    out_dirs.append(run_dir)
                else:
                    failed.append(run.id)
                continue
            if k8s_used and not dry_run:
                k8s.teardown()  # compose 輪次之前：K8s 的 app / db 縮到 0
            reasons = []
            if prev_app is None:
                reasons.append("第一輪")
            elif run.app != prev_app:
                reasons.append("app 設定改變")
            elif run.reset_db and not smoke:
                reasons.append("reset_db")
            print(f"\n--- [{i}/{len(runs)}] {run.id} · {run.label}")
            print(f"    app：DB_POOL_SIZE={run.app.db_pool_size} THREADPOOL_SIZE={run.app.threadpool_size}"
                  f" · 重置：{'、'.join(reasons) if reasons else '略過（沿用上一輪的容器）'}")
            cmd = locust_command(lab, eff, run_dir)
            if dry_run:
                if reasons:
                    _reset(shell, build=build)
                shell.show(cmd)
                prev_app = run.app
                out_dirs.append(run_dir)
                continue

            try:
                if reasons:
                    _reset(shell, build=build)
                prev_app = run.app
                before = _app_state(shell)
                _verify_app(before, run.app)

                if run_dir.exists():
                    shutil.rmtree(run_dir)
                run_dir.mkdir(parents=True)
                run_dir.chmod(0o777)  # locust 容器以非 root 身分寫入 bind mount

                shell.show(cmd)
                sampler = Sampler(pre.project).start()
                try:
                    outcome = _run_locust(shell, cmd, eff, run_dir, _timeout_for(eff, smoke), pre.project)
                finally:
                    sampler.stop()
                sampler.write_csv(run_dir / RESOURCES_CSV)
                for err in sampler.errors:
                    print(f"  sampler：{err}", file=sys.stderr)

                after = _app_state(shell)
                warnings = list(outcome.warnings)
                if before and (after is None or after.container_id != before.container_id):
                    warnings.append("壓測期間 app 容器被重建或消失 —— 這輪數據不可信")
                if not sampler.samples:
                    warnings.append("沒有任何資源採樣")
                for w in warnings:
                    _banner([f"{run.id}：{w}"])

                meta = RunMeta(
                    lab=lab,
                    question=exp.question,
                    run=eff,
                    started_at=outcome.started_at,
                    ended_at=outcome.ended_at,
                    git_sha=pre.git_sha,
                    docker_cpus=pre.docker_cpus,
                    foreign_containers=pre.foreign_containers,
                    command=cmd,
                    smoke=smoke,
                    project=pre.project,
                    cpusets=pre.cpusets,
                    locust_exit_code=outcome.exit_code,
                    warnings=warnings,
                )
                (run_dir / RUN_JSON).write_text(meta.model_dump_json(indent=2), encoding="utf-8")

                if outcome.ok:
                    out_dirs.append(run_dir)
                    _print_run_line(results_dir, run, outcome)
                else:
                    failed.append(run.id)
                    _print_failure(run, run_dir, outcome)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, RuntimeError, OSError) as e:
                failed.append(run.id)
                prev_app = None  # 環境狀態不明 → 下一輪強制重置
                print(f"  !! {run.id} 失敗：{e}", file=sys.stderr)
    finally:
        print()
        shell.set_env(build_env(lab, prev_app or AppConfig()))
        try:
            shell.compose("down", "-v", "--remove-orphans", check=False)
        except (subprocess.SubprocessError, OSError) as e:
            print(f"  !! compose down 失敗：{e}", file=sys.stderr)
        if k8s_used and not dry_run:
            try:
                k8s.teardown()
            except (subprocess.SubprocessError, OSError) as e:
                print(f"  !! K8s teardown 失敗：{e}", file=sys.stderr)

    if not dry_run:
        _print_summary(results_dir, [r for r in runs if results_dir / r.id in out_dirs], failed)
    if failed:
        raise ExperimentFailed(lab, failed, out_dirs)
    return out_dirs


def _run_k8s_round(
    shell: _Shell, exp: Experiment, run: Run, eff: Run, run_dir: Path, pre: Preflight, *, smoke: bool, build: bool
) -> bool:
    """一輪 K8s 壓測：改寫 manifests → 拆掉上一輪 → 兩段式部署並驗證 → 開記錄 → Locust → 收檔。"""
    if smoke:
        eff = k8s.smoke_adjust(eff)
    kc = eff.k8s
    assert kc is not None
    lab_dir = REPO_ROOT / "labs" / exp.lab
    base = k8s.load_manifests(lab_dir, kc.manifests, kc.exclude)
    rendered, where = k8s.render(base, eff)
    knobs = " ".join(f"{k}={v}" for k, v in {**eff.app.env(), **kc.env}.items())
    print(
        f"    K8s：replicas={kc.replicas or '（manifest）'} workers={kc.workers} cpu_limit={kc.cpu_limit or '（manifest）'}"
        f" liveness={'有' if kc.liveness else '無'} strategy={kc.strategy or '（manifest）'} · {knobs}"
    )
    cmd = locust_command(exp.lab, eff, run_dir, host=k8s.APP_URL)
    if shell.dry_run:
        print(f"  $ {' '.join(k8s.kubectl('delete', 'deployment,hpa', '--all'))}")
        print(f"  $ {' '.join(k8s.kubectl('apply', '-f', f'labs/{exp.lab}/{kc.manifests}/（旋鈕代入後）', ns=False))}")
        for a in kc.actions:
            print(f"  @t={a.at_s:.0f}s $ {' '.join(k8s.kubectl(*a.kubectl))}")
        shell.show(cmd)
        return True

    if not k8s.cluster_ok():
        raise RuntimeError("kubectl --context orbstack 連不上叢集：OrbStack 的 Kubernetes 有開嗎？")
    _ensure_image(shell, build=build)
    shell.compose("down", "-v", "--remove-orphans")  # compose 的靶機不能和 K8s 同時吃 CPU
    k8s.teardown()
    report = k8s.deploy(rendered, eff)
    print(f"    部署完成：DB {report.apply_db_s:.0f}s、app {report.apply_app_s:.0f}s；"
          f"{sum(p.serving for p in report.pods)}/{len(report.pods)} 個 Pod 在回 /readyz")
    if kc.host_by_ip:
        # Service 每次部署都重建，ClusterIP 會變：部署完才查得到
        cmd = locust_command(exp.lab, eff, run_dir, host=k8s.service_url())

    if run_dir.exists():
        shutil.rmtree(run_dir)
    run_dir.mkdir(parents=True)
    run_dir.chmod(0o777)  # locust 容器以非 root 身分寫入 bind mount
    (run_dir / "manifests.yaml").write_text(k8s.dump(rendered), encoding="utf-8")

    cg_start = k8s.cgroup_snapshot("start")
    shell.show(cmd)
    watcher = k8s.ClusterWatcher(kc.actions).start()
    sampler = Sampler(pre.project).start()
    try:
        outcome = _run_locust(shell, cmd, eff, run_dir, _timeout_for(eff, smoke), pre.project)
    finally:
        sampler.stop()
        watcher.stop()
    cg_end = k8s.cgroup_snapshot("end")
    sampler.write_csv(run_dir / RESOURCES_CSV)
    watcher.write(run_dir)
    k8s.write_cgroup(run_dir / "cgroup_cpu.csv", cg_start + cg_end)
    k8s.collect_artifacts(run_dir, report.started_ts)
    k8s.write_report(run_dir / "k8s.json", report, where)
    for err in sampler.errors + watcher.errors:
        print(f"  sampler：{err}", file=sys.stderr)

    warnings = list(outcome.warnings) + report.warnings
    if not sampler.samples:
        warnings.append("沒有任何資源採樣")
    for w in warnings:
        _banner([f"{run.id}：{w}"])
    meta = RunMeta(
        lab=exp.lab,
        question=exp.question,
        run=eff,
        started_at=outcome.started_at,
        ended_at=outcome.ended_at,
        git_sha=pre.git_sha,
        docker_cpus=pre.docker_cpus,
        foreign_containers=pre.foreign_containers,
        command=cmd,
        smoke=smoke,
        project=pre.project,
        cpusets={k: v for k, v in pre.cpusets.items() if k == "locust"},  # K8s 的 Pod 不綁 cpuset，只有 Locust 有
        locust_exit_code=outcome.exit_code,
        warnings=warnings,
    )
    (run_dir / RUN_JSON).write_text(meta.model_dump_json(indent=2), encoding="utf-8")
    if outcome.ok:
        _print_run_line(run_dir.parent, run, outcome)
    else:
        _print_failure(run, run_dir, outcome)
    return outcome.ok


def _print_run_line(results_dir: Path, run: Run, outcome: LocustOutcome) -> None:
    try:
        r = load_run(results_dir, run)
    except (OSError, ValueError) as e:
        print(f"  OK {run.id}（讀回失敗：{e}）")
        return
    s = r.summary
    secs = (outcome.ended_at - outcome.started_at).total_seconds()
    note = f" · Locust rc={outcome.exit_code}（有失敗請求時本來就是 1）" if outcome.exit_code else ""
    print(
        f"  OK {run.id}：{s.requests:,} req · {s.rps:,.1f} RPS · p95 {s.p95_ms:,.0f} ms · "
        f"fail {s.fail_ratio * 100:.1f}% · {secs:.0f}s{note}",
        flush=True,
    )


def _print_failure(run: Run, run_dir: Path, outcome: LocustOutcome) -> None:
    print(f"  FAIL {run.id}：沒有產出 {STATS_CSV}（Locust rc={outcome.exit_code}）", file=sys.stderr)
    log = run_dir / "locust.log"
    if log.exists():
        tail = log.read_text(encoding="utf-8", errors="replace").splitlines()[-25:]
        print("  ---- locust.log 最後 25 行 ----", file=sys.stderr)
        for line in tail:
            print(f"  | {line}", file=sys.stderr)


def _print_summary(results_dir: Path, ok_runs: list[Run], failed: list[str]) -> None:
    head = f"{'run':<24}{'requests':>10}{'RPS':>10}{'p50 ms':>10}{'p95 ms':>10}{'fail %':>9}{'app CPU%':>10}{'locust CPU%':>13}"
    print("=" * len(head))
    print(head)
    print("-" * len(head))
    for run in ok_runs:
        try:
            r = load_run(results_dir, run)
        except (OSError, ValueError):
            continue
        s = r.summary
        print(
            f"{run.id:<24}{s.requests:>10,}{s.rps:>10,.1f}{s.p50_ms:>10,.0f}{s.p95_ms:>10,.0f}"
            f"{s.fail_ratio * 100:>9.2f}{mean_cpu(r, 'app'):>10.0f}{mean_cpu(r, 'locust'):>13.0f}"
        )
    for rid in failed:
        print(f"{rid:<24}{'FAILED':>10}")
    print("=" * len(head), flush=True)
