"""中文朗讀長度估算與字幕切句。

估算單位是「音節」：中文字 1 個；阿拉伯數字照中文念法算（312 = 三百一十二 = 5）；
西文單字約每 3 個字母 1 個音節。標點換算成停頓秒數。速度預設每秒 4 個音節。
"""

import math
import re
import unicodedata
from dataclasses import dataclass

PAUSE_SHORT = 0.2  # ，、：；
PAUSE_LONG = 0.45  # 。？！
SHORT_PUNCT = "，、：；,;:"
LONG_PUNCT = "。？！?!"
SYMBOLS = {"%": 3, "×": 1, "÷": 2, "≈": 2, "→": 1, "+": 1, "=": 2, "≥": 3, "≤": 3, "/": 1}

_TOKEN = re.compile(r"\d[\d,]*(?:\.\d+)?|[A-Za-z][A-Za-z_'\-]*|.", re.S)

# 字幕：一條 cue 最多約 18 個全形字寬，手機直式也只佔一行半
CUE_MAX_UNITS = 36


def _is_wide(ch: str) -> bool:
    return unicodedata.east_asian_width(ch) in ("W", "F")


def _int_syllables(whole: str) -> int:
    """照中文念法數音節：100 一百 = 2、312 三百一十二 = 5、4829 四千八百二十九 = 7、20349 兩萬零三百四十九 = 8。"""
    digits = whole.lstrip("0")
    if not digits:
        return 1  # 零
    if len(digits) > 8:
        return len(digits)  # 太長就逐位念
    syl, zero_pending = 0, False
    n = len(digits)
    for i, ch in enumerate(digits):
        pos = n - 1 - i  # 0 個、1 十、2 百、3 千、4 萬…
        if ch == "0":
            zero_pending = True
            if pos == 4:
                syl += 1  # 萬
            continue
        if zero_pending and syl:
            syl += 1  # 零
        zero_pending = False
        teen = ch == "1" and pos % 4 == 1 and i == 0  # 十二 而不是 一十二
        syl += (0 if teen else 1) + (1 if pos % 4 else 0)
        if pos == 4:
            syl += 1  # 萬
    return syl


def _number_syllables(tok: str) -> float:
    whole, _, frac = tok.replace(",", "").partition(".")
    syl = _int_syllables(whole)
    if frac:
        syl += 1 + len(frac)  # 點 + 逐位
    return syl


def syllables(text: str) -> float:
    total = 0.0
    for tok in _TOKEN.findall(text):
        if tok[0].isdigit():
            total += _number_syllables(tok)
        elif tok[0].isascii() and tok[0].isalpha():
            if tok.isupper() and len(tok) <= 5:
                total += len(tok)  # 縮寫逐字母念：RPS、CPU、ORM
            else:
                total += max(1, math.ceil(len(tok) / 3))
        elif tok in SYMBOLS:
            total += SYMBOLS[tok]
        elif _is_wide(tok) and tok not in SHORT_PUNCT + LONG_PUNCT + "「」『』（）《》—…":
            total += 1
    return total


def pauses(text: str) -> float:
    short = sum(text.count(c) for c in SHORT_PUNCT)
    long_ = sum(text.count(c) for c in LONG_PUNCT)
    if text and text[-1] in LONG_PUNCT:
        long_ -= 1  # 句尾的停頓交給段落之間的留白
    return short * PAUSE_SHORT + long_ * PAUSE_LONG


def speech_seconds(text: str, cps: float) -> float:
    return syllables(text) / cps + pauses(text)


def display_units(text: str) -> float:
    return sum(2 if _is_wide(c) else 1 for c in text)


# ---- 字幕切句 ----
@dataclass
class Cue:
    text: str
    weight: float  # 朗讀時間的相對權重（用來在一段裡分配起訖）


_TRAIL = "，。、；：,.;: "


def _clauses(sentence: str) -> list[str]:
    """把一句切成子句，標點黏在前一段後面。"""
    parts = re.split(r"(?<=[，、；：])", sentence)
    return [p for p in parts if p]


def _hard_split(text: str, max_units: float) -> list[str]:
    """子句本身就太長：盡量斷在西文單字或數字之間，不切開它們。"""
    out, cur = [], ""
    for tok in _TOKEN.findall(text):
        if cur and display_units(cur + tok) > max_units:
            out.append(cur)
            cur = tok.lstrip()
        else:
            cur += tok
    if cur:
        out.append(cur)
    return out


def split_cues(text: str, max_units: float = CUE_MAX_UNITS) -> list[Cue]:
    sentences = [s for s in re.split(r"(?<=[。？！?!])", text) if s.strip()]
    chunks: list[str] = []
    for sentence in sentences:
        cur = ""
        for clause in _clauses(sentence):
            if display_units(clause.rstrip(_TRAIL)) > max_units:
                if cur:
                    chunks.append(cur)
                    cur = ""
                chunks.extend(_hard_split(clause, max_units))
                continue
            if cur and display_units((cur + clause).rstrip(_TRAIL)) > max_units:
                chunks.append(cur)
                cur = clause
            else:
                cur += clause
        if cur:
            chunks.append(cur)
    cues: list[Cue] = []
    for chunk in chunks:
        shown = chunk.strip().rstrip(_TRAIL)
        if not shown:
            continue
        cues.append(Cue(text=shown, weight=syllables(chunk) + pauses(chunk) * 4 + 0.5))
    return cues
