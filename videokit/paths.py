"""產線用到的路徑與固定規格。"""

from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
VIDEOS_DIR = REPO_ROOT / "videos"
WEB_DIR = Path(__file__).resolve().parent / "web"
BUILD_ROOT = REPO_ROOT / ".videobuild"  # 暫存（不進版控）
CPU_LOCK = REPO_ROOT / ".labruns" / "cpu.lock"  # 與壓測共用的 CPU 鎖（見 SPEC）

WIDTH = 1920
HEIGHT = 1080
FPS = 30
AUDIO_EXTS = (".wav", ".m4a", ".mp3")
FULL_TRACK_STEM = "full"  # 一次錄完整支：audio/full.(wav|m4a|mp3)


@dataclass(frozen=True)
class Chapter:
    """一支影片的所有檔案位置。"""

    name: str  # 例如 "ch01"

    @property
    def dir(self) -> Path:
        return VIDEOS_DIR / self.name

    @property
    def source(self) -> Path:
        return self.dir / "script.toml"

    @property
    def page(self) -> Path:
        return self.dir / "index.html"

    @property
    def data_py(self) -> Path:
        return self.dir / "data.py"

    @property
    def data_js(self) -> Path:
        return self.dir / "data.js"

    @property
    def timeline_json(self) -> Path:
        return self.dir / "timeline.json"

    @property
    def timeline_js(self) -> Path:
        return self.dir / "timeline.js"

    @property
    def script_md(self) -> Path:
        return self.dir / "script.md"

    @property
    def srt(self) -> Path:
        return self.dir / "subtitles.srt"

    @property
    def vtt(self) -> Path:
        return self.dir / "subtitles.vtt"

    @property
    def mp4(self) -> Path:
        return self.dir / f"{self.name}.mp4"

    @property
    def audio_dir(self) -> Path:
        return self.dir / "audio"

    @property
    def build(self) -> Path:
        return BUILD_ROOT / self.name

    @property
    def silent_mp4(self) -> Path:
        return self.build / "silent.mp4"


def chapter(name: str) -> Chapter:
    ch = Chapter(name)
    if not ch.source.exists():
        known = sorted(p.name for p in VIDEOS_DIR.iterdir() if (p / "script.toml").exists())
        raise SystemExit(f"找不到 {ch.source}（現有：{', '.join(known) or '無'}）")
    return ch
