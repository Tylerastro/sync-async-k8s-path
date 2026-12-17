"""講稿來源檔（videos/chNN/script.toml）：每支影片唯一的講稿來源。

格式：

    title = "第 1 章　sync vs async 到底差在哪"
    cps = 4.0                      # 選填：朗讀速度（字／秒），預設 4

    [[segment]]
    id = "hook"                    # 小寫英數與底線；也是錄音檔名 audio/hook.wav
    min_s = 9                      # 這段畫面至少要幾秒（動畫需要的時間）
    visual = "畫面說明（給人看，不會出現在影片裡）"
    text = \"\"\"
    旁白文字。一段可以有好幾句。
    \"\"\"

script.md、subtitles.srt / .vtt、timeline.json 都由它產生，不要手改那些檔案。
"""

import re
import tomllib
from pathlib import Path

from pydantic import BaseModel, Field, field_validator, model_validator

_ID = re.compile(r"^[a-z0-9][a-z0-9_]*$")


class Segment(BaseModel):
    id: str
    text: str
    visual: str
    min_s: float = Field(gt=0)

    @field_validator("id")
    @classmethod
    def _id_ok(cls, v: str) -> str:
        if not _ID.match(v):
            raise ValueError(f"段 id {v!r} 只能用小寫英數與底線（會當錄音檔名）")
        if v == "full":
            raise ValueError("段 id 不可叫 full（保留給整支單一音檔）")
        return v

    @field_validator("text", "visual")
    @classmethod
    def _squash(cls, v: str) -> str:
        # TOML 多行字串裡的換行只是排版：中文之間直接接起來，兩邊都是西文才補空白
        out = ""
        for line in (ln.strip() for ln in v.strip().splitlines()):
            if not line:
                continue
            if out and out[-1].isascii() and out[-1].isalnum() and line[0].isascii() and line[0].isalnum():
                out += " "
            out += line
        return out


class Storyboard(BaseModel):
    title: str
    cps: float = Field(default=4.0, gt=0)
    segments: list[Segment] = Field(alias="segment", min_length=1)

    @model_validator(mode="after")
    def _unique(self) -> "Storyboard":
        seen: set[str] = set()
        for s in self.segments:
            if s.id in seen:
                raise ValueError(f"段 id 重複：{s.id}")
            seen.add(s.id)
        return self


def load(path: Path) -> Storyboard:
    with path.open("rb") as f:
        return Storyboard.model_validate(tomllib.load(f))
