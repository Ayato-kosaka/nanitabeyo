#!/usr/bin/env python3
"""#2238 店舗向けサイトの書体を、使用する文字だけに絞る。

使い方: python3 app-business/scripts/lp-images/fonts.py <Noto Sans JP の TTF のフォルダ>
    フォルダには NotoSansJP-Medium.ttf・NotoSansJP-Bold.ttf・NotoSansJP-Black.ttf を置く（Google Fonts で配布、SIL Open Font License 1.1）。
    fonttools と brotli が必要。
文を変更して新しい文字が増えた場合に実行する。app/features/lp/site/site.test.tsx が、足りない文字を検出する。
"""

import pathlib
import sys

from fontTools import subset

APP = pathlib.Path(__file__).resolve().parents[2]
CHARS = APP / "app/features/lp/site/font-chars.txt"
SOURCES = [*(APP / "app/features/lp/site").glob("*.ts*"), APP / "app/features/lp/ApplyForm.tsx", APP / "public/lp.js"]
WEIGHTS = {"Medium": 500, "Bold": 700, "Black": 900}


def main():
    folder = pathlib.Path(sys.argv[1])
    kana = {chr(code) for code in (*range(0x3041, 0x3097), *range(0x30A1, 0x30FD))}
    ascii_marks = {chr(code) for code in range(0x20, 0x7F)}
    found = {char for path in SOURCES for char in path.read_text("utf-8") if ord(char) > 0x7F}
    text = "".join(sorted(found | kana | ascii_marks))
    CHARS.write_text(text + "\n", "utf-8")
    # halt と chws は、ブラウザーが「。「」のような約物の間隔を詰めるために使う。name の 13・14 は、使用許諾の表示
    options = subset.Options(
        flavor="woff2",
        layout_features=["ccmp", "chws", "halt", "kern", "liga", "palt"],
        name_IDs=[0, 1, 2, 4, 5, 6, 13, 14],
        hinting=False,
    )
    for name, weight in WEIGHTS.items():
        font = subset.load_font(folder / f"NotoSansJP-{name}.ttf", options)
        cutter = subset.Subsetter(options)
        cutter.populate(text=text)
        cutter.subset(font)
        out = APP / f"public/lp/noto-sans-jp-{weight}.woff2"
        subset.save_font(font, out, options)
        print(out.name, len(text), f"{out.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
