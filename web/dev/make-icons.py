"""生成 PWA 图标：红色圆底加白色音符线条。只用标准库（zlib、struct），3x3 超采样抗锯齿。

用法：python web/dev/make-icons.py
输出：web/icons/icon-192.png、icon-512.png（圆形，四角透明）、icon-maskable-512.png（满铺，留安全边距）、apple-touch-icon.png（180，满铺）
"""
import math
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "icons"))

RED = (236, 65, 65)
WHITE = (255, 255, 255)


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot(px - cx, py - cy)


def note_shapes(scale):
    """返回用单位坐标（0..1）描述的音符：两个空心符头、两根符干、一道符梁，描边宽度随 scale 缩放。"""
    s = scale
    cx, cy = 0.5, 0.5
    def p(x, y):
        return (cx + (x - 0.5) * s, cy + (y - 0.5) * s)
    stroke = 0.045 * s
    head_r = 0.085 * s
    # 符头（空心圆环）
    heads = [p(0.36, 0.70), p(0.66, 0.64)]
    # 符干与符梁
    stems = [(p(0.36 + 0.085, 0.70), p(0.36 + 0.085, 0.30)), (p(0.66 + 0.085, 0.64), p(0.66 + 0.085, 0.24))]
    beam = (p(0.36 + 0.085, 0.30), p(0.66 + 0.085, 0.24))
    return heads, stems, beam, stroke, head_r


def render(size, circle, note_scale):
    heads, stems, beam, stroke, head_r = note_shapes(note_scale)
    ss = 3
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r = g = b = a = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    u = (x + (sx + 0.5) / ss) / size
                    v = (y + (sy + 0.5) / ss) / size
                    inside = True
                    if circle:
                        inside = math.hypot(u - 0.5, v - 0.5) <= 0.5
                    if not inside:
                        continue
                    on_note = False
                    for hx, hy in heads:
                        if abs(math.hypot(u - hx, v - hy) - head_r) <= stroke / 2:
                            on_note = True
                    for (ax, ay), (bx, by) in stems + [beam]:
                        if seg_dist(u, v, ax, ay, bx, by) <= stroke / 2:
                            on_note = True
                    col = WHITE if on_note else RED
                    r += col[0]; g += col[1]; b += col[2]; a += 255
            n = ss * ss
            row += bytes((int(r / n), int(g / n), int(b / n), int(a / n)))
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = b"".join(rows)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def main():
    os.makedirs(OUT, exist_ok=True)
    jobs = [
        ("icon-192.png", 192, True, 0.78),
        ("icon-512.png", 512, True, 0.78),
        ("icon-maskable-512.png", 512, False, 0.56),
        ("apple-touch-icon.png", 180, False, 0.66),
    ]
    for name, size, circle, scale in jobs:
        write_png(os.path.join(OUT, name), size, render(size, circle, scale))
        print("已生成", name)


if __name__ == "__main__":
    main()
