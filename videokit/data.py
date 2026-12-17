"""每支影片的數據：videos/chNN/data.py 的 build() 從 labs/*/results/ 讀原始數據，回傳 Pydantic model。

產出 videos/chNN/data.js（window.VK_DATA）。畫面上的數字只能從這裡來，不在 scene.js 裡寫死。
"""

import importlib.util
import json

from pydantic import BaseModel

from videokit.paths import Chapter


def build(ch: Chapter) -> BaseModel | None:
    if not ch.data_py.exists():
        return None
    spec = importlib.util.spec_from_file_location(f"videos_{ch.name}_data", ch.data_py)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    model = mod.build()
    if not isinstance(model, BaseModel):
        raise SystemExit(f"{ch.data_py}：build() 要回傳 pydantic BaseModel，拿到 {type(model).__name__}")
    return model


def write(ch: Chapter) -> BaseModel | None:
    model = build(ch)
    payload = model.model_dump(mode="json") if model is not None else {}
    ch.data_js.write_text(
        "// 由 videokit 從 labs/*/results/ 產生（videos/%s/data.py），不要手改。\n"
        "window.VK_DATA = %s;\n" % (ch.name, json.dumps(payload, ensure_ascii=False, indent=1)),
        encoding="utf-8",
    )
    return model
