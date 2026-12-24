#!/usr/bin/env python3
"""一般向けサイトの画像を作る。使い方: python3 lp-consumer/scripts/images.py <撮影した画面のフォルダ>

画面の撮り方は shoot.mjs。写真（photos/）は AI で生成したもので、実在の店舗・人・料理ではない。
サイトでは「写真はイメージです」と表示する。
"""

import importlib.util
import pathlib
import sys

from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent / "public" / "img"
# 端末の画面に傾きを合わせてはめる処理は、店舗向けサイトと同じものを使う
spec = importlib.util.spec_from_file_location("lp_images", HERE.parents[1] / "app-business/scripts/lp-images/build.py")
lp_images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lp_images)

SCREENS = ["choose", "vote", "vote-result", "saved"]
# 手順の 3 枚は、その手順で操作する所だけを切り出す（撮影した画面の上端からの位置。CSS の px）
STEP_HEIGHT = 340
STEPS = {"search": 0, "choose": 290, "result": 200}
# 写真の中の端末の画面の 4 隅（左上・右上・右下・左下）
CHOOSE_SCREEN = [(0.4365, 0.3947), (0.598, 0.3807), (0.6474, 0.6553), (0.4828, 0.6698)]


def save(image, name, widths, quality=80):
    for width in widths:
        size = (width, round(image.height * width / image.width))
        path = OUT / f"{name}-{width}.webp"
        image.resize(size, Image.LANCZOS).save(path, "WEBP", quality=quality, method=6)
        print(f"{path.name} {size[0]}x{size[1]} {path.stat().st_size // 1024}KB")


def main():
    shots = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    opened = lambda name: Image.open(shots / f"{name}.png").convert("RGB")
    for name in SCREENS:
        save(opened(name), f"screen-{name}", [390, 640])
    for name, top in STEPS.items():
        image = opened(name)
        scale = image.width / 390
        save(image.crop((0, round(top * scale), image.width, round((top + STEP_HEIGHT) * scale))), f"step-{name}", [390, 760])
    photo = Image.open(HERE / "photos/choose.webp").convert("RGB")
    save(lp_images.put_on_screen(photo, opened("choose-pasta"), CHOOSE_SCREEN), "photo-choose", [560, 1120])
    save(Image.open(HERE / "photos/table.webp").convert("RGB"), "photo-table", [768, 1536])
    save(Image.open(HERE / "photos/street.webp").convert("RGB"), "photo-street", [800, 1600])


if __name__ == "__main__":
    main()
