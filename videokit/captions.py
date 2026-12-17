"""從講稿 + 時間軸產生 script.md（給人照著念）、subtitles.srt / subtitles.vtt。"""

from dataclasses import dataclass

from videokit.paths import AUDIO_EXTS, FULL_TRACK_STEM, Chapter
from videokit.speech import speech_seconds, split_cues
from videokit.storyboard import Storyboard
from videokit.timeline import Timeline

CUE_TAIL_S = 0.3  # 最後一條字幕在講完後多留一下


@dataclass
class TimedCue:
    start: float
    end: float
    text: str


def cues(sb: Storyboard, tl: Timeline) -> list[TimedCue]:
    out: list[TimedCue] = []
    for seg, tm in zip(sb.segments, tl.segments, strict=True):
        parts = split_cues(seg.text)
        total = sum(c.weight for c in parts) or 1.0
        span = tm.speech_end - tm.speech_start
        acc = 0.0
        for i, c in enumerate(parts):
            s = tm.speech_start + span * acc / total
            acc += c.weight
            e = tm.speech_start + span * acc / total
            if i == len(parts) - 1:
                e = min(tm.end, e + CUE_TAIL_S)
            out.append(TimedCue(round(s, 3), round(e, 3), c.text))
    return out


def _ts(t: float, sep: str) -> str:
    ms = round(t * 1000)
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def srt(items: list[TimedCue]) -> str:
    return "\n".join(f"{i}\n{_ts(c.start, ',')} --> {_ts(c.end, ',')}\n{c.text}\n" for i, c in enumerate(items, 1))


def vtt(items: list[TimedCue]) -> str:
    body = "\n".join(f"{_ts(c.start, '.')} --> {_ts(c.end, '.')}\n{c.text}\n" for c in items)
    return "WEBVTT\n\n" + body


def _mmss(t: float) -> str:
    m, s = divmod(t, 60)
    return f"{int(m):02d}:{s:04.1f}"


def script_md(ch: Chapter, sb: Storyboard, tl: Timeline) -> str:
    src = {"estimate": "依字數估算（每秒約 %.0f 字，含標點停頓）" % sb.cps, "segments": "依逐段錄音的實際長度"}[tl.source]
    exts = "|".join(e.lstrip(".") for e in AUDIO_EXTS)
    lines = [
        f"# {sb.title}　講稿",
        "",
        "> 由 `script.toml` 產生，不要手改；改講稿請改 `script.toml` 後重跑 "
        f"`uv run --group video python -m videokit render {ch.name}`。",
        "",
        f"- 全長 **{_mmss(tl.duration)}**，{len(tl.segments)} 段；時間軸來源：{src}。",
        f"- 逐段錄音：每段存成 `audio/<段id>.({exts})`，例如 `audio/{tl.segments[0].id}.wav`，"
        f"再跑 `uv run --group video python -m videokit dub {ch.name}`：每段長度會依錄音調整、重新算圖。",
        f"- 一次錄完整支：照下表的時間點念，存成 `audio/{FULL_TRACK_STEM}.({exts})`，跑同一條 `dub` 指令，直接合成、不重算。",
        "- 起訖是這段畫面在影片裡的時間；「開口」是旁白開始的時間點。",
        "",
    ]
    for i, (seg, tm) in enumerate(zip(sb.segments, tl.segments, strict=True), 1):
        est = speech_seconds(seg.text, sb.cps)
        took = f"錄音 {tm.speech_end - tm.speech_start:.1f} 秒" if tm.audio else f"預估朗讀 {est:.1f} 秒"
        lines += [
            f"## {i:02d}　`{seg.id}`　{_mmss(tm.start)} – {_mmss(tm.end)}",
            "",
            f"開口 {_mmss(tm.speech_start)}・本段 {tm.dur:.1f} 秒・{took}",
            "",
            f"> {seg.text}",
            "",
            f"畫面：{seg.visual}",
            "",
        ]
    return "\n".join(lines)


def write_all(ch: Chapter, sb: Storyboard, tl: Timeline) -> list[TimedCue]:
    items = cues(sb, tl)
    ch.srt.write_text(srt(items), encoding="utf-8")
    ch.vtt.write_text(vtt(items), encoding="utf-8")
    ch.script_md.write_text(script_md(ch, sb, tl), encoding="utf-8")
    return items
