"""写真の中の端末の画面に、撮影した画面をはめる。一般向けサイトの画像（lp-consumer/scripts/images.py）が使う。

店舗向けサイトの画像の一覧・出所・使用の条件は、app-business/app/features/lp/site/images.ts にある。
"""

from PIL import Image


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
