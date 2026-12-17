"""labkit — 跑 lab、採樣資源、出圖的共用工具（只在 host 上用，不進靶機 image）。

    uv run python -m labkit run  <lab> [--smoke] [--only RUN_ID ...] [--dry-run] [--no-build]
    uv run python -m labkit plot <lab> [--smoke]
    uv run python -m labkit run all [--smoke]       # 依課程順序跑完整個階段 A（每個 lab 跑完立刻出圖）

每個 lab 資料夾提供兩支檔案：
    experiment.py  →  EXPERIMENT: labkit.spec.Experiment（要跑哪幾輪）
    plot.py        →  main(results_dir: Path, figures_dir: Path) -> list[Path]（出哪幾張圖）

模組：
    spec      Experiment / Run / AppConfig（實驗規格）
    runner    序列執行：compose 重置 → 驗證旋鈕 → 採樣 → Locust → 收檔
    sampler   壓測期間背景輪詢 docker stats → resources.csv
    results   讀回一輪的產出（RunResult、Summary、mean_cpu、peak_mem、endpoint）
    plots     四種標準圖：timeseries / bars / sweep / resources
    style     全課程共用的色票、CJK 字型、標題列版面
"""
