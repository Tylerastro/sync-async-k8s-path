"""videokit 指令列。

    uv run --group video python -m videokit prepare ch01     # 數據 + 時間軸 + 講稿 / 字幕（不開瀏覽器）
    uv run --group video python -m videokit render  ch01     # 上面 + 逐格算圖 + 編碼 → videos/ch01/ch01.mp4
    uv run --group video python -m videokit dub     ch01     # 合成配音（逐段錄音：重算；整支音檔：直接合成）
    uv run --group video python -m videokit frames  ch01 --at 12 40.5   # 抽單張畫格檢查
    uv run --group video python -m videokit frames  ch01 --mid          # 每段中間各抽一張
    uv run --group video python -m videokit probe   ch01     # ffprobe 規格
"""

import argparse
import shutil
import sys
from pathlib import Path

from videokit import captions, data, media, storyboard, timeline
from videokit.lock import cpu_lock
from videokit.paths import Chapter, chapter
from videokit.timeline import Timeline

MAX_MB = 15.0


def log(msg: str) -> None:
    print(f"[videokit] {msg}", file=sys.stderr)


def prepare(ch: Chapter, *, use_audio: bool) -> tuple[Timeline, media.AudioInputs]:
    """數據 → 時間軸 → script.md / 字幕。有逐段錄音時，時間軸依錄音長度。"""
    sb = storyboard.load(ch.source)
    data.write(ch)
    ids = [s.id for s in sb.segments]
    audio = media.find_audio(ch, ids)
    for p in audio.unknown:
        log(f"警告：{p.name} 對不上任何段 id（{', '.join(ids)}），略過")
    if audio.full and audio.segments:
        raise SystemExit(
            f"audio/ 裡同時有整支音檔 {audio.full.name} 和 {len(audio.segments)} 個逐段錄音；兩種只能擇一，移走其中一種再跑"
        )
    secs: dict[str, float] = {}
    files: dict[str, str] = {}
    if use_audio and audio.segments:
        missing = [i for i in ids if i not in audio.segments]
        if missing:
            log(f"警告：這些段還沒錄，先用估算長度並留白：{', '.join(missing)}")
        for sid, src in audio.segments.items():
            secs[sid] = media.clean_clip(src, ch.build / "audio" / f"{sid}.wav")
            files[sid] = str(src.relative_to(ch.dir))
            log(f"錄音 {src.name}：裁掉頭尾靜音後 {secs[sid]:.2f}s")
    tl = timeline.build(ch, sb, secs, files)
    timeline.write(ch, tl)
    captions.write_all(ch, sb, tl)
    log(f"{ch.name}：{len(tl.segments)} 段、全長 {tl.duration:.1f}s（{tl.source}）→ script.md、subtitles.srt/.vtt、timeline.js、data.js")
    return tl, audio


def finish(ch: Chapter, tl: Timeline, audio: media.AudioInputs) -> None:
    """無聲影片 → 加上旁白（若有）與字幕軌 → videos/chNN/chNN.mp4。"""
    voice: Path | None = None
    if audio.segments:
        voice = ch.build / "voice.wav"
        clips = {sid: ch.build / "audio" / f"{sid}.wav" for sid in audio.segments}
        media.mix_segments(tl, clips, voice)
    elif audio.full:
        voice = ch.build / "voice.wav"
        raw = media.fit_full_track(audio.full, tl.duration, voice)
        _check_full_len(raw, tl.duration)
    media.mux(ch.silent_mp4, voice, ch.srt, ch.mp4)
    report(ch)


def _check_full_len(raw: float, video_s: float) -> None:
    if raw > video_s + 1.0:
        log(f"警告：整支音檔 {raw:.1f}s 比影片 {video_s:.1f}s 長，超出的部分被裁掉；念得比講稿慢時改用逐段錄音")
    elif raw < video_s - 10:
        log(f"提醒：整支音檔 {raw:.1f}s，比影片 {video_s:.1f}s 短很多，後段會沒有聲音")


def report(ch: Chapter) -> None:
    p = media.probe(ch.mp4)
    log(
        f"{ch.mp4.relative_to(ch.dir.parent.parent)}：{p.duration:.1f}s、{p.width}x{p.height}、{p.fps} fps、"
        f"{p.vcodec}/{p.pix_fmt}、audio={p.acodec or '無'}、字幕軌={'有' if p.subtitle else '無'}、"
        f"faststart={'是' if p.faststart else '否'}、{p.size_mb:.1f} MB"
    )
    if p.size_mb > MAX_MB:
        log(f"警告：超過 {MAX_MB:.0f} MB")


def cmd_render(ch: Chapter, workers: int) -> None:
    from videokit.render import render_video

    with cpu_lock(f"videokit render {ch.name}"):
        tl, audio = prepare(ch, use_audio=True)
        render_video(ch, tl.duration, ch.silent_mp4, workers=workers)
        finish(ch, tl, audio)


def cmd_dub(ch: Chapter, workers: int) -> None:
    sb = storyboard.load(ch.source)
    audio = media.find_audio(ch, [s.id for s in sb.segments])
    if audio.full and not audio.segments:
        # 一次錄完整支：沿用目前的時間軸與畫面，只換聲音，不重算
        if not ch.timeline_json.exists() or not ch.mp4.exists():
            raise SystemExit(f"還沒有 {ch.mp4.name}，先跑 render {ch.name}")
        with cpu_lock(f"videokit dub {ch.name}"):
            ch.build.mkdir(parents=True, exist_ok=True)
            video_only = ch.build / "video_only.mp4"
            media.run(media.ffmpeg("-i", str(ch.mp4), "-map", "0:v", "-c", "copy", str(video_only)))
            # 以影片實際長度為準：render 之後若又跑過 prepare，timeline.json 可能已經不是這支影片的
            length = media.duration(video_only)
            voice = ch.build / "voice.wav"
            raw = media.fit_full_track(audio.full, length, voice)
            _check_full_len(raw, length)
            media.mux(video_only, voice, ch.srt, ch.mp4)
            log(f"整支音檔 {audio.full.name}（{raw:.1f}s）已合成，畫面與字幕沒有重算")
            report(ch)
        return
    if not audio.segments:
        raise SystemExit(f"{ch.audio_dir} 裡沒有錄音（逐段：<段id>.wav|m4a|mp3；整支：full.wav|m4a|mp3）")
    cmd_render(ch, workers)


def _parse_times(ch: Chapter, args: argparse.Namespace) -> list[float]:
    tl = timeline.read(ch.timeline_json)
    times = list(args.at or [])
    if args.mid:
        times += [round((s.start + s.end) / 2, 2) for s in tl.segments]
    if args.every:
        t = args.every / 2
        while t < tl.duration:
            times.append(round(t, 2))
            t += args.every
    if not times:
        raise SystemExit("給 --at 秒數、--mid 或 --every 秒數")
    return sorted(set(times))


def main() -> None:
    ap = argparse.ArgumentParser(prog="videokit", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("prepare", "render", "dub", "frames", "probe", "preview"):
        p = sub.add_parser(name)
        p.add_argument("chapter", help="例如 ch01")
        if name in ("render", "dub", "preview"):
            p.add_argument("--workers", type=int, default=4, help="平行算圖的分頁數（預設 4）")
        if name == "frames":
            p.add_argument("--at", type=float, nargs="*", help="秒數")
            p.add_argument("--mid", action="store_true", help="每段中間各一張")
            p.add_argument("--every", type=float, help="每隔幾秒一張")
            p.add_argument("--out", type=Path, help="輸出資料夾（預設 .videobuild/chNN/frames）")
        if name == "preview":
            p.add_argument("--from", dest="t0", type=float, required=True)
            p.add_argument("--to", dest="t1", type=float, required=True)
    args = ap.parse_args()
    ch = chapter(args.chapter)

    if args.cmd == "prepare":
        sb = storyboard.load(ch.source)
        if media.find_audio(ch, [s.id for s in sb.segments]).segments:  # 要用 ffmpeg 處理錄音
            with cpu_lock(f"videokit prepare {ch.name}"):
                prepare(ch, use_audio=True)
        else:
            prepare(ch, use_audio=True)
    elif args.cmd == "render":
        cmd_render(ch, args.workers)
    elif args.cmd == "dub":
        cmd_dub(ch, args.workers)
    elif args.cmd == "frames":
        from videokit.render import stills

        out = args.out or ch.build / "frames"
        if out.exists() and args.out is None:
            shutil.rmtree(out)
        with cpu_lock(f"videokit frames {ch.name}"):
            prepare(ch, use_audio=True)
            for p in stills(ch, _parse_times(ch, args), out):
                print(p)
    elif args.cmd == "preview":
        from videokit.render import render_video

        out = ch.build / f"preview_{args.t0:g}-{args.t1:g}.mp4"
        with cpu_lock(f"videokit preview {ch.name}"):
            tl, _ = prepare(ch, use_audio=True)
            render_video(ch, tl.duration, out, workers=args.workers, t0=args.t0, t1=args.t1)
        print(out)
    elif args.cmd == "probe":
        report(ch)


if __name__ == "__main__":
    main()
