#!/usr/bin/env python3
"""店舗向けサイトの画像を作る。使い方: python3 app-business/scripts/lp-images/build.py <撮った画面の置き場所>

撮り方は e2e-business/tests/lp-images.spec.ts。
写真（photo-*.webp）は AI で生成したもので、実在の店舗・人ではない。サイトでは「写真はイメージです」と表示する。
"""

import pathlib
import sys

from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parents[1] / "public" / "lp"
# 表示する最大の幅（CSS の px）の 2 倍まで
SHOTS = {
    "ledger": [1180, 2240],
    "ledger-phone": [780],
    "booking": [1104],
    "booking-phone": [780],
    "seating": [1280],
    "seating-phone": [780],
    "detail": [760],
    "offline": [956],
    "guest": [780],
}
# 写真の中の端末の画面の 4 隅（左上・右上・右下・左下。写真の幅と高さに対する割合）
COUNTER_SCREEN = [(0.1827, 0.3224), (0.7736, 0.3224), (0.775, 0.6255), (0.1827, 0.6266)]


def save(image, name, widths, quality):
    for width in widths:
        size = (width, round(image.height * width / image.width))
        path = OUT / (f"{name}-{width}.webp" if len(widths) > 1 else f"{name}.webp")
        image.resize(size, Image.LANCZOS).save(path, "WEBP", quality=quality, method=6)
        print(f"{path.name} {size[0]}x{size[1]} {path.stat().st_size // 1024}KB")


def solve(rows, values):
    """小さな連立一次方程式を解く（numpy を必要にしない）"""
    n = len(values)
    table = [list(row) + [value] for row, value in zip(rows, values)]
    for i in range(n):
        pivot = max(range(i, n), key=lambda r: abs(table[r][i]))
        table[i], table[pivot] = table[pivot], table[i]
        table[i] = [cell / table[i][i] for cell in table[i]]
        for r in range(n):
            if r != i:
                table[r] = [a - table[r][i] * b for a, b in zip(table[r], table[i])]
    return [row[n] for row in table]


def put_on_screen(photo, screen, corners):
    """画面の画像を、写真の中の端末の画面に、傾きを合わせてはめる"""
    scale = 2  # 縁のぎざぎざを抑えるため、2 倍で描いてから縮める
    width, height = photo.width * scale, photo.height * scale
    target = [(x * width, y * height) for x, y in corners]
    source = [(0, 0), (screen.width, 0), (screen.width, screen.height), (0, screen.height)]
    rows, values = [], []
    for (x, y), (u, v) in zip(target, source):
        rows += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        values += [u, v]
    matrix = solve(rows, values)
    size = (width, height)
    warped = screen.transform(size, Image.PERSPECTIVE, matrix, Image.BICUBIC)
    mask = Image.new("L", screen.size, 255).transform(size, Image.PERSPECTIVE, matrix, Image.BICUBIC)
    # 店内の明るさに合わせて、画面の白を少し落とす
    warped = Image.blend(warped, Image.new("RGB", size, (40, 32, 24)), 0.08)
    result = photo.resize(size, Image.LANCZOS)
    result.paste(warped, (0, 0), mask)
    return result.resize(photo.size, Image.LANCZOS)


def cover(image, ratio):
    """縦横比を合わせるため、下を切り落とす"""
    return image.crop((0, 0, image.width, min(image.height, round(image.width / ratio))))


def main():
    shots = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    for name, widths in SHOTS.items():
        save(Image.open(shots / f"{name}.png").convert("RGB"), name, widths, 84)
    photo = Image.open(HERE / "photo-counter.webp").convert("RGB")
    (left, top), (right, _), (_, bottom), _ = COUNTER_SCREEN
    ratio = (right - left) * photo.width / ((bottom - top) * photo.height)
    screen = cover(Image.open(shots / "ledger.png").convert("RGB"), ratio)
    save(put_on_screen(photo, screen, COUNTER_SCREEN), "photo-counter", [560, 1120], 82)


if __name__ == "__main__":
    main()
