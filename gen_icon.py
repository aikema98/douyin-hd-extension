#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""无依赖生成扩展图标 PNG（16/48/128）。"""
import zlib, struct, os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")

def write_png(path, w, h, rgba_rows):
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        c += struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
        return c
    raw = b"".join(b"\x00" + bytes(row) for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", ihdr)
           + chunk(b"IDAT", zlib.compress(raw, 9))
           + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)

# 5x7 位图字体：H D 4 K
FONT = {
    "H": ["10001","10001","11111","10001","10001","10001","10001"],
    "D": ["11110","10001","10001","10001","10001","10001","11110"],
    "4": ["00100","01100","10100","00100","00100","11111","00100"],
    "K": ["10001","10010","10100","11000","10100","10010","10001"],
    "0": ["01110","10001","10001","10001","10001","10001","01110"],
    "1": ["00100","01100","00100","00100","00100","00100","01110"],
    "8": ["01110","10001","10001","01110","10001","10001","01110"],
}

def draw_text(buf, W, H, text, x, y, scale, color):
    for ch in text:
        glyph = FONT.get(ch)
        if not glyph:
            x += 6 * scale
            continue
        for gy in range(7):
            row = glyph[gy]
            for gx in range(5):
                if row[gx] == "1":
                    for sy in range(scale):
                        for sx in range(scale):
                            px, py = x + gx * scale + sx, y + gy * scale + sy
                            if 0 <= px < W and 0 <= py < H:
                                buf[py][px] = color
        x += 6 * scale

def make_icon(size):
    W = H = size
    buf = [[(0, 0, 0, 0) for _ in range(W)] for _ in range(H)]

    # 圆角半径
    r = size * 0.22
    c1 = (0x00, 0xf2, 0xea)  # 抖音青
    c2 = (0xff, 0x00, 0x50)  # 抖音粉

    for y in range(H):
        for x in range(W):
            # 圆角矩形判断
            dx = max(r - x, x - (W - 1 - r), 0)
            dy = max(r - y, y - (H - 1 - r), 0)
            if dx * dx + dy * dy <= r * r:
                # 对角线渐变
                t = (x + y) / (W + H - 2)
                col = (int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
                buf[y][x] = (next(col), next(col), next(col), 255)

    # 白色播放三角
    tri = size * 0.34
    ox = W * 0.5 - tri * 0.18
    oy = H * 0.5 - tri * 0.5
    for y in range(H):
        for x in range(W):
            # 三角形内部（重心坐标）
            fx = (x - ox) / (tri if tri else 1)
            fy = (y - oy) / (tri if tri else 1)
            if fx >= 0 and fy >= 0 and fx + fy <= 1.05:
                # 左斜边
                if fy <= -fx + 1.0 or fy <= fx * 1.0:
                    pass
            # 用更直接的方式：右三角
    # 直接画右三角：顶点在左，底边在右
    tri = size * 0.30
    px = W * 0.42
    py = H * 0.5
    for y in range(H):
        for x in range(W):
            nx = (x - px) / tri
            ny = (y - py) / tri
            if nx >= 0 and nx <= 1 and abs(ny) <= (1 - nx):
                buf[y][x] = (255, 255, 255, 255)

    # HD 角标
    if size >= 48:
        scale = max(1, size // 22)
        draw_text(buf, W, H, "HD", int(W * 0.55), int(H * 0.62), scale, (255, 255, 255, 255))

    rows = []
    for y in range(H):
        row = []
        for x in range(W):
            row.extend(buf[y][x])
        rows.append(row)
    return rows

for s in (16, 48, 128):
    rows = make_icon(s)
    write_png(os.path.join(OUT, f"icon{s}.png"), s, s, rows)
    print("generated", s)
print("done")
