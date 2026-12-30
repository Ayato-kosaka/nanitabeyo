#!/usr/bin/env python3
"""撮影した画面と操作の並び（scene.json）から、1.5 倍速の動画・一覧画像・静止画を書き出す。

使い方: python3 compose.py <scene.json>
必要なもの: Pillow、ffmpeg（libx264）、日本語の太字の書体（MATERIALS_FONT で指定できる）
"""
import json
import math
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

SPEED, FPS = 1.5, 30
CAPTION_MIN = 1.85  # 説明 1 件を表示する最短の秒数（1.5 倍速の後）
RING = 0.5  # 選択した位置の輪を表示する秒数
ACCENT, BAND, BACK = (240, 85, 55), (31, 35, 40), (148, 163, 184)

scene = json.load(open(sys.argv[1]))
os.makedirs(scene["out"], exist_ok=True)
is_phone = scene["device"] == "phone"
WIDTH, HEIGHT = scene["size"]["width"], scene["size"]["height"]
W = 780 if is_phone else 1920
H = round(W * HEIGHT / WIDTH / 2) * 2
B = 116 if is_phone else 184  # 説明の帯の高さ。PC の動画は、スマートフォンでも読める大きさの文字を 2 行まで表示する
K = W / WIDTH  # 画面の 1px が、書き出しの何 px か


def path_of(name):
    return os.path.join(scene["out"], f"{scene['id']}{name}")


def find_font():
    if os.environ.get("MATERIALS_FONT"):
        return os.environ["MATERIALS_FONT"], 0
    found = subprocess.run(["fc-match", "-f", "%{file}\t%{index}\t%{lang}", "Noto Sans CJK JP:bold:lang=ja"], capture_output=True, text=True)
    file, index, langs = (found.stdout + "\t\t").split("\t")[:3]
    if "ja" not in langs.split("|"):
        sys.exit("日本語の書体がありません。fonts-noto-cjk を導入するか、MATERIALS_FONT で書体のファイルを指定してください")
    return file, int(index or 0) & 0xFFFF


FONT = find_font()


def ease(p):
    return p * p * (3 - 2 * p)


# ── 時間の割り当て。操作の並びを、1.5 倍速の後の時間の上に配置する ──────────────
spans, captions, rings = [], [], []
clock = raw = 0.0
now = {"frame": None, "zoom": None, "at": None, "is_down": False}


def push(seconds, **extra):
    """等倍の秒数を、1.5 倍速の後のコマ数にして追加する"""
    global clock, raw
    n = max(1, round(seconds / SPEED * FPS))
    spans.append({**now, **extra, "n": n, "t": clock})
    clock += n / FPS
    raw += n / FPS * SPEED


def close_caption():
    if captions:
        short = CAPTION_MIN - (clock - captions[-1]["t"])
        if short > 0:
            push(short * SPEED)
        captions[-1]["end"] = clock


for item in scene["items"]:
    kind = item["k"]
    if kind == "caption":
        close_caption()
        captions.append({"t": clock, "text": item["text"]})
    elif kind == "frame":
        before, now["frame"] = now["frame"], item["f"]
        if before != item["f"]:
            push(item["fade"] or SPEED / FPS, before=before if item["fade"] else None)
    elif kind == "dwell":
        push(item["s"])
    elif kind == "move":
        at = (item["x"], item["y"])
        if not is_phone:
            start = now["at"] or (WIDTH * 0.62, HEIGHT * 0.72)
            push(min(0.95, 0.32 + math.dist(start, at) / 1700), path=(start, at))
        now["at"] = at
    elif kind == "press":
        rings.append({"t": clock, "at": (item["x"], item["y"])})
        now["is_down"] = item.get("isHeld", False)
        push(0.16)
    elif kind == "release":
        now["is_down"] = False
    elif kind == "zoom":
        before, now["zoom"] = now["zoom"], item["rect"]
        if before != now["zoom"]:
            push(item["s"], zoom_from=before, is_zooming=True)
    elif kind == "run":
        files = item["files"]
        n = max(len(files), round(item["s"] / SPEED * FPS))
        for i in range(n):
            step = i * len(files) // n
            now["frame"] = files[step]
            if item.get("points"):
                now["at"] = item["points"][step]
            push(SPEED / FPS)
push(1.2)
close_caption()

# ── 描画 ────────────────────────────────────────────────
views = {}


def view(file, rect, is_fast=False):
    """画面を書き出しの大きさにする。rect は拡大する範囲（画面の px）"""
    key = (file, tuple(rect or ()))
    if key not in views:
        while len(views) >= 4:
            views.pop(next(iter(views)))
        image = Image.open(file).convert("RGB")
        s = image.width / WIDTH
        x, y, w, h = rect or (0, 0, WIDTH, HEIGHT)
        box = (x * s, y * s, min(image.width, (x + w) * s), min(image.height, (y + h) * s))
        views[key] = image.resize((W, H), Image.BILINEAR if is_fast else Image.LANCZOS, box=box, reducing_gap=2.0)
    return views[key]


def sprite(size, draw):
    """4 倍で描いて縮小し、輪郭を滑らかにする"""
    image = Image.new("RGBA", (size * 4, size * 4))
    draw(ImageDraw.Draw(image))
    return image.resize((size, size), Image.LANCZOS)


def draw_cursor(d):
    z = 8 * 1.02
    points = [(x * z, y * z) for x, y in [(4, 2), (19, 13.5), (12.4, 14.4), (16.3, 21.6), (13.4, 23.1), (9.6, 15.8), (4, 20.4)]]
    d.line(points + points[:2], fill="white", width=18, joint="curve")
    d.polygon(points, fill=(20, 22, 26, 255))


CURSOR, TIP = sprite(57, draw_cursor), (8, 4)
R = round(24 * K)
FINGER = sprite(R * 2 + 4, lambda d: d.ellipse((8, 8, R * 8 + 8, R * 8 + 8), fill=(30, 34, 40, 70), outline=(255, 255, 255, 230), width=12))


def draw_ring(p):
    size = round((10 + 30 * ease(p)) * max(K, 1.2) * 2 + 14)
    alpha = round(255 * (1 - p) ** 0.7)
    return sprite(size, lambda d: d.ellipse((20, 20, size * 4 - 20, size * 4 - 20), outline=(*ACCENT, alpha), width=round(20 * max(1, K))))


def is_hiragana(c):
    return "ぁ" <= c <= "ん"


def split_lines(text, font, room):
    """1 行に収まらない説明を、語の途中を避けて、長さの近い 2 行に分ける"""
    if font.getlength(text) <= room:
        return [text]
    found = []
    for i in range(1, len(text)):
        before, after = text[i - 1], text[i]
        is_quoted = text.count("「", 0, i) > text.count("」", 0, i)
        if after in "、。」）ーっゃゅょッャュョ" or before in "「（" or is_quoted:
            continue
        # 読点の後を優先し、次に、助詞などのひらがなの後で別の字種が始まる位置とする
        rank = 0 if before in "、：" else 1 if is_hiragana(before) and not is_hiragana(after) else 4
        longest = max(font.getlength(text[:i]), font.getlength(text[i:]))
        found.append((longest > room, longest + rank * font.size * 1.5, i))
    i = min(found)[2]
    return [text[:i], text[i:]]


def draw_band(text):
    image = Image.new("RGB", (W, B), BAND)
    size, margin = (28, 20) if is_phone else (66, 48)
    font = ImageFont.truetype(FONT[0], size, index=FONT[1])
    lines = [text] if is_phone else split_lines(text, font, W - margin * 2)
    while max(map(font.getlength, lines)) > W - margin * 2 and size > 20:
        size -= 1
        font = font.font_variant(size=size)
    for i, line in enumerate(lines):
        y = B / 2 + (i - (len(lines) - 1) / 2) * size * 1.26
        ImageDraw.Draw(image).text((margin, y), line, font=font, fill="white", anchor="lm")
    return image


def put(image, tile, at, rect, offset):
    x, y, w, _ = rect or (0, 0, WIDTH, HEIGHT)
    z = W / w
    image.paste(tile, (round((at[0] - x) * z - offset[0]), round((at[1] - y) * z - offset[1])), tile)


def draw_screen(span, j):
    """1 コマの画面。帯は含まない"""
    t, p = span["t"] + j / FPS, (j + 1) / span["n"]
    rect = span["zoom"]
    if span.get("is_zooming"):
        full = (0, 0, WIDTH, HEIGHT)
        rect = [a + (b - a) * ease(p) for a, b in zip(span["zoom_from"] or full, rect or full)]
    image = view(span["frame"], rect, span.get("is_zooming"))
    if span.get("before") and p < 1:
        image = Image.blend(view(span["before"], rect), image, p)
    image = image.copy()
    for ring in rings:
        if 0 <= t - ring["t"] < RING:
            tile = draw_ring((t - ring["t"]) / RING)
            put(image, tile, ring["at"], rect, (tile.width / 2, tile.height / 2))
    at = span["at"]
    if span.get("path"):
        (x0, y0), (x1, y1) = span["path"]
        at = (x0 + (x1 - x0) * ease(p), y0 + (y1 - y0) * ease(p))
    is_pressed = span["is_down"] or any(-0.16 <= t - ring["t"] < 0.22 for ring in rings)
    if at and not is_phone:
        put(image, CURSOR, at, rect, TIP)
    elif at and is_pressed:
        put(image, FINGER, at, rect, (R + 2, R + 2))
    return image


def is_still(span):
    """動きの無い区間。1 コマだけ描画し、残りは同じ内容を書き出す"""
    moving = span.get("path") or span.get("is_zooming") or span.get("before")
    end = span["t"] + span["n"] / FPS
    return not moving and not any(span["t"] - RING < ring["t"] < end + 0.16 for ring in rings)


encoder = subprocess.Popen(
    ["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H + B}", "-r", str(FPS), "-i", "-"]
    + "-c:v libx264 -preset veryfast -crf 21 -tune animation -pix_fmt yuv420p -g 60 -movflags +faststart -an".split()
    + [path_of(".mp4")],
    stdin=subprocess.PIPE,
)
bands = [draw_band(c["text"]) for c in captions]
ends = [None] * len(captions)  # 説明ごとの最後の画面。一覧画像と、再生前の画像に使用する
current = -1
for span in spans:
    while current + 1 < len(captions) and span["t"] >= captions[current + 1]["t"] - 1e-6:
        current += 1
    image = data = None
    for j in range(span["n"]):
        if data is None or not is_still(span):
            image = Image.new("RGB", (W, H + B), BAND)
            image.paste(draw_screen(span, j), (0, 0))
            if current >= 0:
                image.paste(bands[current], (0, H))
            data = image.tobytes()
        encoder.stdin.write(data)
    if current >= 0:
        ends[current] = image
encoder.stdin.close()
if encoder.wait():
    sys.exit("動画を書き出せませんでした")

ends[min(len(ends) - 1, scene["poster"])].save(path_of("-poster.jpg"), quality=84, optimize=True, progressive=True)
columns, width = (6, 300) if is_phone else (3, 640)
height = round((H + B) * width / W)
rows = math.ceil(len(ends) / columns)
sheet = Image.new("RGB", (min(columns, len(ends)) * (width + 10) + 10, rows * (height + 10) + 10), BACK)
for i, image in enumerate(ends):
    sheet.paste(image.resize((width, height), Image.LANCZOS), (10 + i % columns * (width + 10), 10 + i // columns * (height + 10)))
sheet.save(path_of("-sheet.jpg"), quality=86)

stills = []
for i, still in enumerate(scene["stills"], 1):
    image = Image.open(still["file"]).convert("RGB")
    if still["mark"]:
        s = image.width / WIDTH
        x, y, w, h = still["mark"]
        box = (max(2, (x - 5) * s), max(2, (y - 5) * s), min(image.width - 3, (x + w + 5) * s), min(image.height - 3, (y + h + 5) * s))
        ImageDraw.Draw(image).rounded_rectangle(box, radius=14, outline=ACCENT, width=6)
    if image.width > W:
        image = image.resize((W, round(image.height * W / image.width)), Image.LANCZOS)
    image.save(path_of(f"-{i}.jpg"), quality=86, optimize=True)
    stills.append({"file": f"{scene['id']}-{i}.jpg", "text": still["text"], "w": image.width, "h": image.height})

result = {
    "id": scene["id"], "w": W, "h": H + B, "seconds": round(clock, 2), "rawSeconds": round(raw, 2), "stills": stills,
    "captions": [{"t": round(c["t"], 2), "seconds": round(c["end"] - c["t"], 2), "text": c["text"]} for c in captions],
}
json.dump(result, open(path_of(".json"), "w"), ensure_ascii=False, indent="\t")
