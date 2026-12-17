"""CPU 鎖：算圖、開 Chrome、ffmpeg 編碼前先拿，避免污染同機的壓測數據。

鎖是一個目錄（mkdir 是原子操作）；owner 檔寫是誰、何時拿的。
被 Ctrl-C 或 SIGTERM 中斷也會放鎖。不會刪別人的鎖。
"""

import os
import signal
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime

from videokit.paths import CPU_LOCK


def _owner() -> str:
    try:
        return (CPU_LOCK / "owner").read_text(encoding="utf-8").strip()
    except OSError:
        return "（owner 檔不存在）"


@contextmanager
def cpu_lock(role: str, poll_s: float = 5.0) -> Iterator[None]:
    CPU_LOCK.parent.mkdir(parents=True, exist_ok=True)
    waited = 0.0
    while True:
        try:
            CPU_LOCK.mkdir()
            break
        except FileExistsError:
            if waited % 60 == 0:
                print(f"[videokit] 等 CPU 鎖（持有者：{_owner()}，已等 {waited / 60:.0f} 分鐘）", file=sys.stderr)
            time.sleep(poll_s)
            waited += poll_s
    (CPU_LOCK / "owner").write_text(f"{role} pid={os.getpid()} {datetime.now().astimezone():%Y-%m-%d %H:%M:%S}\n", encoding="utf-8")

    def _on_term(signum, _frame):  # SIGTERM 也走 finally 放鎖
        raise SystemExit(128 + signum)

    previous = signal.signal(signal.SIGTERM, _on_term)
    print(f"[videokit] 拿到 CPU 鎖（{role}）", file=sys.stderr)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)
        try:
            (CPU_LOCK / "owner").unlink(missing_ok=True)
            CPU_LOCK.rmdir()
        except OSError as e:
            print(f"[videokit] 放鎖失敗：{e}", file=sys.stderr)
        else:
            print("[videokit] 已放 CPU 鎖", file=sys.stderr)
