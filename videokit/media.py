"""ffmpeg / ffprobe 包裝：編碼參數、錄音前處理、混音、合成 MP4。"""

import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from videokit.paths import AUDIO_EXTS, FPS, FULL_TRACK_STEM, Chapter
from videokit.timeline import Timeline

AUDIO_RATE = 48_000
LOUDNESS = "loudnorm=I=-16:TP=-1.5:LRA=11"  # 旁白常用的響度；loudnorm 會升頻，後面要 aresample
TRIM_DB = "-45dB"  # 低於這個音量視為靜音（裁掉錄音頭尾）

# H.264 編碼：平面圖形用 -tune animation；固定 threads 讓同一份輸入編出同一份檔案
X264 = [
    "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-tune", "animation",
    "-g", str(FPS * 4), "-threads", "8", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
]  # fmt: skip
RGB_TO_YUV = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"


def run(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        print(proc.stderr[-3000:], file=sys.stderr)
        raise SystemExit(f"ffmpeg 失敗（exit {proc.returncode}）：{' '.join(cmd[:6])} …")


def ffmpeg(*args: str) -> list[str]:
    return ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args]


def encoder_cmd(out: Path) -> list[str]:
    """從 stdin 讀 PNG 串流編成 MP4。"""
    return ffmpeg(
        "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "png", "-i", "-",
        "-vf", RGB_TO_YUV, *X264, "-r", str(FPS), "-movflags", "+faststart", str(out),
    )  # fmt: skip


@dataclass
class Probe:
    duration: float
    width: int | None
    height: int | None
    fps: str | None
    vcodec: str | None
    pix_fmt: str | None
    acodec: str | None
    subtitle: bool
    size_mb: float
    faststart: bool


def probe(path: Path) -> Probe:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout  # fmt: skip
    info = json.loads(out)
    v = next((s for s in info["streams"] if s["codec_type"] == "video"), {})
    a = next((s for s in info["streams"] if s["codec_type"] == "audio"), {})
    head = path.read_bytes()[:4096] if path.stat().st_size else b""
    moov, mdat = head.find(b"moov"), head.find(b"mdat")
    return Probe(
        duration=float(info["format"]["duration"]),
        width=v.get("width"),
        height=v.get("height"),
        fps=v.get("r_frame_rate"),
        vcodec=v.get("codec_name"),
        pix_fmt=v.get("pix_fmt"),
        acodec=a.get("codec_name"),
        subtitle=any(s["codec_type"] == "subtitle" for s in info["streams"]),
        size_mb=path.stat().st_size / 1_000_000,
        faststart=moov != -1 and (mdat == -1 or moov < mdat),
    )


def duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout  # fmt: skip
    return float(out.strip())


# ---- 錄音 ----
@dataclass
class AudioInputs:
    segments: dict[str, Path]  # 段 id → 錄音檔
    full: Path | None  # 整支單一音檔
    unknown: list[Path]  # 檔名對不上任何段 id


def find_audio(ch: Chapter, ids: list[str]) -> AudioInputs:
    segs: dict[str, Path] = {}
    full: Path | None = None
    unknown: list[Path] = []
    if ch.audio_dir.is_dir():
        for p in sorted(ch.audio_dir.iterdir()):
            if p.suffix.lower() not in AUDIO_EXTS:
                continue
            if p.stem == FULL_TRACK_STEM:
                if full is not None:
                    raise SystemExit(f"audio/ 裡有兩個整支音檔：{full.name}、{p.name}，只留一個")
                full = p
            elif p.stem in ids:
                if p.stem in segs:
                    raise SystemExit(f"段 {p.stem} 有兩個錄音檔：{segs[p.stem].name}、{p.name}，只留一個")
                segs[p.stem] = p
            else:
                unknown.append(p)
    return AudioInputs(segs, full, unknown)


def clean_clip(src: Path, dst: Path) -> float:
    """裁掉頭尾靜音、單聲道 48 kHz、響度一致。回傳處理後的秒數。"""
    trim = f"silenceremove=start_periods=1:start_threshold={TRIM_DB}:start_silence=0.08"
    af = f"{trim},areverse,{trim},areverse,{LOUDNESS},aresample={AUDIO_RATE}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    run(ffmpeg("-i", str(src), "-af", af, "-ac", "1", "-ar", str(AUDIO_RATE), "-c:a", "pcm_s16le", str(dst)))
    return duration(dst)


def mix_segments(tl: Timeline, clips: dict[str, Path], out: Path) -> None:
    """每段錄音放在該段的開口時間，其餘補靜音，長度剛好等於影片。"""
    placed = [(tm, clips[tm.id]) for tm in tl.segments if tm.id in clips]
    if not placed:
        raise SystemExit("沒有任何段落的錄音")
    args: list[str] = []
    chains: list[str] = []
    for i, (tm, path) in enumerate(placed):
        args += ["-i", str(path)]
        ms = round(tm.speech_start * 1000)
        chains.append(f"[{i}:a]adelay={ms}:all=1[a{i}]")
    joined = "".join(f"[a{i}]" for i in range(len(placed)))
    graph = ";".join(chains) + (
        f";{joined}amix=inputs={len(placed)}:normalize=0:dropout_transition=0,"
        f"apad,atrim=0:{tl.duration:.3f},aresample={AUDIO_RATE}[out]"
    )
    run(ffmpeg(*args, "-filter_complex", graph, "-map", "[out]", "-ac", "1", "-c:a", "pcm_s16le", str(out)))


def fit_full_track(src: Path, video_s: float, out: Path) -> float:
    """整支單一音檔：響度一致、補靜音或裁到影片長度。回傳原始錄音秒數。"""
    raw = duration(src)
    af = f"{LOUDNESS},aresample={AUDIO_RATE},apad,atrim=0:{video_s:.3f}"
    out.parent.mkdir(parents=True, exist_ok=True)
    run(ffmpeg("-i", str(src), "-af", af, "-ac", "1", "-c:a", "pcm_s16le", str(out)))
    return raw


def mux(video: Path, audio: Path | None, srt: Path, out: Path) -> None:
    """影片串流直接複製（不重新編碼）＋ AAC 旁白 ＋ 內嵌字幕軌（mov_text，播放器可開關）。"""
    tmp = out.with_suffix(".tmp.mp4")
    args = ["-i", str(video)]
    maps = ["-map", "0:v"]
    if audio is not None:
        args += ["-i", str(audio)]
        maps += ["-map", "1:a"]
    args += ["-i", str(srt)]
    maps += ["-map", f"{2 if audio is not None else 1}:s"]
    codecs = ["-c:v", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=chi"]
    if audio is not None:
        codecs += ["-c:a", "aac", "-b:a", "128k", "-ar", str(AUDIO_RATE)]
    run(ffmpeg(*args, *maps, *codecs, "-movflags", "+faststart", str(tmp)))
    tmp.replace(out)
