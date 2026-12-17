"""逐格算圖：Playwright 開系統的 Google Chrome，對每一格呼叫 window.seek(t) 再截圖，PNG 直接灌進 ffmpeg。

畫面只由 t 決定（scene.js 不讀時鐘、不用亂數），所以多個分頁可以平行算不同的格，
寫進 ffmpeg 時再照順序排好：同一份輸入永遠得到同一串畫格。
"""

import asyncio
import base64
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

from playwright.async_api import Page, async_playwright

from videokit.media import encoder_cmd
from videokit.paths import FPS, HEIGHT, WIDTH, Chapter

CHROME_ARGS = [
    "--force-color-profile=srgb",
    "--font-render-hinting=none",
    "--hide-scrollbars",
    "--disable-lcd-text",
    "--disable-features=CalculateNativeWinOcclusion",
]


async def _open(ch: Chapter, n: int):
    pw = await async_playwright().start()
    browser = await pw.chromium.launch(channel="chrome", headless=True, args=CHROME_ARGS)
    ctx = await browser.new_context(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1)
    pages: list[Page] = []
    url = ch.page.as_uri() + "?render"
    for _ in range(n):
        page = await ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
        await page.goto(url)
        try:
            await page.wait_for_function("window.VK_READY === true", timeout=15_000)
        except Exception as e:
            raise SystemExit(f"{ch.page} 沒有就緒（window.VK_READY）：{errors or e}") from e
        pages.append(page)
    cdps = [await ctx.new_cdp_session(p) for p in pages]
    return pw, browser, pages, cdps


async def _shot(page: Page, cdp, t: float) -> bytes:
    err = await page.evaluate("t => window.seek(t)", t)
    if err:
        raise RuntimeError(f"seek({t:.3f}) 失敗：{err}")
    res = await cdp.send("Page.captureScreenshot", {"format": "png", "optimizeForSpeed": True})
    return base64.b64decode(res["data"])


async def _frames(ch: Chapter, times: list[float], workers: int, sink) -> None:
    pw, browser, pages, cdps = await _open(ch, workers)
    try:
        total = len(times)
        started = time.monotonic()
        next_report = 0.0
        for i in range(0, total, workers):
            batch = times[i : i + workers]
            shots = await asyncio.gather(*(_shot(pages[k], cdps[k], t) for k, t in enumerate(batch)))
            for k, png in enumerate(shots):
                sink(i + k, png)
            done = min(i + workers, total) / total
            if done >= next_report:
                el = time.monotonic() - started
                eta = el / done * (1 - done) if done else 0
                print(f"[videokit] 算圖 {done:5.1%}（{i + len(batch)}/{total} 格，已 {el:.0f}s，剩約 {eta:.0f}s）", file=sys.stderr)
                next_report += 0.1
    finally:
        await browser.close()
        await pw.stop()


def render_video(ch: Chapter, duration: float, out: Path, workers: int = 4, t0: float = 0.0, t1: float | None = None) -> None:
    """t0..t1（秒）算成 out（無聲 MP4）。"""
    end = duration if t1 is None else min(t1, duration)
    first, last = round(t0 * FPS), round(end * FPS)
    times = [i / FPS for i in range(first, last)]
    out.parent.mkdir(parents=True, exist_ok=True)
    enc = subprocess.Popen(encoder_cmd(out), stdin=subprocess.PIPE)
    q: queue.Queue[bytes | None] = queue.Queue(maxsize=workers * 4)

    def writer() -> None:  # 寫 pipe 在另一條 thread：截圖與編碼同時進行
        assert enc.stdin is not None
        while (chunk := q.get()) is not None:
            enc.stdin.write(chunk)
        enc.stdin.close()

    th = threading.Thread(target=writer, daemon=True)
    th.start()
    try:
        asyncio.run(_frames(ch, times, workers, lambda _i, png: q.put(png)))
    finally:
        q.put(None)
        th.join()
        code = enc.wait()
    if code != 0:
        raise SystemExit(f"ffmpeg 編碼失敗（exit {code}）")


def stills(ch: Chapter, times: list[float], out_dir: Path) -> list[Path]:
    """抽單張畫格（PNG）做檢查。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []

    def sink(i: int, png: bytes) -> None:
        p = out_dir / f"{ch.name}_{times[i]:07.2f}s.png"
        p.write_bytes(png)
        paths.append(p)

    asyncio.run(_frames(ch, times, min(4, len(times)), sink))
    return paths
