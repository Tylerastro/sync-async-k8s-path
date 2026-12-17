"""時間軸：每一段的起訖、旁白的起訖。畫面（scene.js）與字幕都從這裡取時間。

兩種來源：
    estimate   依講稿字數估算（沒有錄音時）
    segments   依 audio/<段id>.* 的實際長度（逐段錄音）；缺錄的段落退回估算並留白
"""

import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from videokit.paths import FPS, HEIGHT, WIDTH, Chapter
from videokit.speech import speech_seconds
from videokit.storyboard import Storyboard

LEAD_S = 0.4  # 段落開始到開口的留白
TAIL_S = 0.8  # 講完到下一段的留白


class SegmentTiming(BaseModel):
    id: str
    start: float
    end: float
    speech_start: float
    speech_end: float
    audio: str | None = None  # 這段用的錄音（相對於影片資料夾）；None = 估算

    @property
    def dur(self) -> float:
        return self.end - self.start


class Timeline(BaseModel):
    chapter: str
    title: str
    fps: int = FPS
    width: int = WIDTH
    height: int = HEIGHT
    source: Literal["estimate", "segments"]
    duration: float
    segments: list[SegmentTiming]

    @property
    def frames(self) -> int:
        return round(self.duration * self.fps)


def _frame(t: float) -> float:
    """對齊到格：同一份輸入永遠落在同一格。"""
    return round(round(t * FPS) / FPS, 4)


def build(ch: Chapter, sb: Storyboard, audio_s: dict[str, float] | None = None, audio_files: dict[str, str] | None = None) -> Timeline:
    """audio_s：段 id → 錄音秒數（已裁掉頭尾靜音）。沒給的段落用估算。"""
    audio_s = audio_s or {}
    audio_files = audio_files or {}
    t = 0.0
    out: list[SegmentTiming] = []
    for seg in sb.segments:
        speech = audio_s.get(seg.id)
        if speech is None:
            speech = speech_seconds(seg.text, sb.cps)
        dur = _frame(max(seg.min_s, LEAD_S + speech + TAIL_S))
        start = _frame(t)
        out.append(
            SegmentTiming(
                id=seg.id,
                start=start,
                end=_frame(start + dur),
                speech_start=_frame(start + LEAD_S),
                speech_end=round(start + LEAD_S + speech, 3),
                audio=audio_files.get(seg.id),
            )
        )
        t = start + dur
    return Timeline(
        chapter=ch.name,
        title=sb.title,
        source="segments" if audio_s else "estimate",
        duration=_frame(t),
        segments=out,
    )


def write(ch: Chapter, tl: Timeline) -> None:
    payload = tl.model_dump(mode="json")
    ch.timeline_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    ch.timeline_js.write_text(
        "// 由 videokit 產生，不要手改。畫面由 window.seek(t) 依這份時間軸決定。\n"
        f"window.VK_TIMELINE = {json.dumps(payload, ensure_ascii=False)};\n",
        encoding="utf-8",
    )


def read(path: Path) -> Timeline:
    return Timeline.model_validate_json(path.read_text(encoding="utf-8"))
