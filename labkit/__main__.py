"""labkit CLI。

    uv run python -m labkit run  <lab|all> [--smoke] [--only RUN_ID ...] [--dry-run] [--no-build]
    uv run python -m labkit plot <lab|all> [--smoke]
"""

import argparse
import importlib
import sys
import time
import traceback
from dataclasses import dataclass
from pathlib import Path

from labkit.runner import REPO_ROOT, ExperimentFailed, run_experiment
from labkit.spec import Experiment

LABS_DIR = REPO_ROOT / "labs"
SMOKE_DIR = REPO_ROOT / ".labruns" / "smoke"


@dataclass
class LabPaths:
    lab: str
    results: Path
    figures: Path


@dataclass
class LabOutcome:
    lab: str
    ok: bool
    note: str


def lab_paths(lab: str, smoke: bool) -> LabPaths:
    if smoke:
        base = SMOKE_DIR / lab
        return LabPaths(lab, base / "results", base / "figures")
    return LabPaths(lab, LABS_DIR / lab / "results", LABS_DIR / lab / "figures")


def all_labs(needs: str) -> list[str]:
    """labs/a*/ 底下有 experiment.py（或 plot.py）的 lab，依名稱排序 = 課程順序。"""
    return sorted(p.parent.name for p in LABS_DIR.glob(f"a*/{needs}"))


def resolve_labs(arg: str, needs: str) -> list[str]:
    if arg == "all":
        labs = all_labs(needs)
        if not labs:
            sys.exit(f"labs/ 底下沒有任何 lab 有 {needs}")
        return labs
    lab = arg.strip("/").removeprefix("labs/")
    if not (LABS_DIR / lab).is_dir():
        sys.exit(f"找不到 labs/{lab}/（可用：{', '.join(all_labs('experiment.py'))}）")
    if not (LABS_DIR / lab / needs).exists():
        sys.exit(f"labs/{lab}/{needs} 不存在")
    return [lab]


def load_experiment_spec(lab: str) -> Experiment:
    mod = importlib.import_module(f"labs.{lab}.experiment")
    exp = getattr(mod, "EXPERIMENT", None)
    if not isinstance(exp, Experiment):
        raise TypeError(f"labs/{lab}/experiment.py 要提供 EXPERIMENT: labkit.spec.Experiment")
    if exp.lab != lab:
        print(f"[labkit] 警告：labs/{lab}/experiment.py 的 EXPERIMENT.lab={exp.lab!r} 與資料夾名不同，以資料夾為準")
        exp = exp.model_copy(update={"lab": lab})
    return exp


def do_plot(lab: str, smoke: bool) -> list[Path]:
    paths = lab_paths(lab, smoke)
    mod = importlib.import_module(f"labs.{lab}.plot")
    main = getattr(mod, "main", None)
    if main is None:
        raise TypeError(f"labs/{lab}/plot.py 要提供 main(results_dir, figures_dir) -> list[Path]")
    paths.figures.mkdir(parents=True, exist_ok=True)
    produced = list(main(paths.results, paths.figures) or [])
    print(f"\n{lab}：{len(produced)} 張圖")
    for p in produced:
        try:
            shown = Path(p).resolve().relative_to(REPO_ROOT)
        except ValueError:
            shown = Path(p)
        print(f"  {shown}")
    return produced


def cmd_run(args: argparse.Namespace) -> int:
    labs = resolve_labs(args.lab, "experiment.py")
    multi = len(labs) > 1
    outcomes: list[LabOutcome] = []
    started = time.monotonic()
    for lab in labs:
        try:
            exp = load_experiment_spec(lab)
            paths = lab_paths(lab, args.smoke)
            only = args.only if not multi else None
            try:
                run_experiment(
                    exp, results_dir=paths.results, smoke=args.smoke, only=only, dry_run=args.dry_run, build=not args.no_build
                )
                outcomes.append(LabOutcome(lab, True, "全部輪次完成"))
            except ExperimentFailed as e:
                outcomes.append(LabOutcome(lab, False, str(e)))
                if not multi:
                    print(f"\n!! {e}", file=sys.stderr)
            # run all：每個 lab 跑完立刻出圖；單一 lab 時留給 `plot` 指令（可先看 summary 再決定）
            if multi and not args.dry_run and (LABS_DIR / lab / "plot.py").exists():
                try:
                    do_plot(lab, args.smoke)
                except Exception as e:  # noqa: BLE001 —— 出圖失敗不該擋下一個 lab
                    traceback.print_exc()
                    outcomes[-1] = LabOutcome(lab, False, f"{outcomes[-1].note}；出圖失敗：{e}")
        except KeyboardInterrupt:
            print("\n中斷。", file=sys.stderr)
            return 130
        except Exception as e:  # noqa: BLE001 —— run all 要繼續下一個 lab
            traceback.print_exc()
            outcomes.append(LabOutcome(lab, False, f"{type(e).__name__}: {e}"))
            if not multi:
                return 1

    if multi:
        mins = (time.monotonic() - started) / 60
        print(f"\n=== run all 結束（{mins:.1f} 分鐘）")
        for o in outcomes:
            print(f"  {'OK  ' if o.ok else 'FAIL'} {o.lab:<28} {o.note}")
    elif not args.dry_run and outcomes and outcomes[0].ok:
        smoke = " --smoke" if args.smoke else ""
        print(f"\n下一步：uv run python -m labkit plot {labs[0]}{smoke}")
    return 0 if all(o.ok for o in outcomes) else 1


def cmd_plot(args: argparse.Namespace) -> int:
    labs = resolve_labs(args.lab, "plot.py")
    rc = 0
    for lab in labs:
        try:
            do_plot(lab, args.smoke)
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            rc = 1
            if len(labs) == 1:
                break
    return rc


def main(argv: list[str] | None = None) -> int:
    if str(REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(REPO_ROOT))  # 讓 `labs.<lab>.experiment` 從任何 cwd 都 import 得到

    parser = argparse.ArgumentParser(prog="python -m labkit", description="跑 lab、出圖")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="依 experiment.py 序列跑完所有輪次")
    p_run.add_argument("lab", help="labs/ 底下的資料夾名，或 all")
    p_run.add_argument("--smoke", action="store_true", help="每輪縮成幾秒，輸出到 .labruns/smoke/")
    p_run.add_argument("--only", nargs="+", metavar="RUN_ID", help="只跑這幾輪（單一 lab 時有效）")
    p_run.add_argument("--dry-run", action="store_true", help="只印出會執行的指令")
    p_run.add_argument("--no-build", action="store_true", help="不先 docker compose build app")
    p_run.set_defaults(func=cmd_run)

    p_plot = sub.add_parser("plot", help="讀 results/ → 產生 figures/*.png")
    p_plot.add_argument("lab", help="labs/ 底下的資料夾名，或 all")
    p_plot.add_argument("--smoke", action="store_true", help="讀 .labruns/smoke/ 的結果")
    p_plot.set_defaults(func=cmd_plot)

    args = parser.parse_args(argv)
    if getattr(args, "only", None) and args.lab == "all":
        parser.error("--only 只能配單一 lab")
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
